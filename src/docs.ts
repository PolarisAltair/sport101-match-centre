// Documents with an expiry date: referees' World Rugby certificates (the file is kept) and players' national IDs or
// passports (only the details are kept, never the photo). Both are read on the person's own phone or computer
// (public/static/scan.js); the server stores what they confirm. Also: the one-time QR hand-off to a phone, the
// expiry reminders (banner, and emails 30, 7 and 1 days before and on the day), and a club's Team page colours.
import { createHash, randomBytes } from 'node:crypto';
import { all, one, run, nowIso } from './db.ts';
const inList = (n: number[]) => n.length ? n.map(Number).join(',') : 'NULL';
import { sendMail } from './mail.ts';
import { html, raw, esc } from './html.ts';
import { sameName } from '../public/static/mrz.js';
import { refFrame } from './discipline.ts';

// ---------- Dates ----------
/** Today in Dubai, YYYY-MM-DD. */
export const todayLocal = () => new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
export const daysLeft = (d: string | null | undefined, today = todayLocal()) =>
  d ? Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86_400_000) : null;
export const SOON = 30;   // banners and tables from a month before
export function expiryText(d: string | null | undefined) {
  const n = daysLeft(d); if (n == null) return 'no expiry date';
  return n < 0 ? `expired ${-n} day${n === -1 ? '' : 's'} ago` : n === 0 ? 'expires today' : n === 1 ? 'expires tomorrow' : `expires in ${n} days`;
}
const isoDate = (s: unknown) => { const v = String(s ?? '').trim(); return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null; };
const readOf = (s: unknown) => { try { return JSON.parse(String(s ?? '') || '{}'); } catch { return {}; } };

// ---------- Countries (national IDs) ----------
/** ISO 3166 alpha-3, as printed in ID cards' and passports' machine-readable zone. */
export const COUNTRIES: [string, string][] = [
  ['ARE', 'United Arab Emirates'], ['QAT', 'Qatar'], ['BHR', 'Bahrain'], ['OMN', 'Oman'], ['SAU', 'Saudi Arabia'], ['KWT', 'Kuwait'],
  ['JOR', 'Jordan'], ['LBN', 'Lebanon'], ['EGY', 'Egypt'], ['IRN', 'Iran'], ['IND', 'India'], ['PAK', 'Pakistan'], ['LKA', 'Sri Lanka'],
  ['SGP', 'Singapore'], ['MYS', 'Malaysia'], ['HKG', 'Hong Kong'], ['CHN', 'China'], ['JPN', 'Japan'], ['KOR', 'South Korea'], ['PHL', 'Philippines'],
  ['ZAF', 'South Africa'], ['KEN', 'Kenya'], ['UGA', 'Uganda'], ['ZWE', 'Zimbabwe'], ['NAM', 'Namibia'], ['MAR', 'Morocco'], ['TUN', 'Tunisia'],
  ['GBR', 'United Kingdom'], ['IRL', 'Ireland'], ['FRA', 'France'], ['ITA', 'Italy'], ['ESP', 'Spain'], ['PRT', 'Portugal'], ['DEU', 'Germany'],
  ['NLD', 'Netherlands'], ['BEL', 'Belgium'], ['ROU', 'Romania'], ['GEO', 'Georgia'], ['AUS', 'Australia'], ['NZL', 'New Zealand'], ['FJI', 'Fiji'],
  ['WSM', 'Samoa'], ['TON', 'Tonga'], ['USA', 'United States'], ['CAN', 'Canada'], ['ARG', 'Argentina'], ['URY', 'Uruguay'], ['CHL', 'Chile'], ['BRA', 'Brazil'],
];
export const countryName = (c: string | null | undefined) => COUNTRIES.find(([k]) => k === c)?.[1] ?? c ?? '';
export const countryOptions = (cur: string | null | undefined) => COUNTRIES.map(([k, n]) => html`<option value="${k}" ${k === cur ? 'selected' : ''}>${n}</option>`);

// ---------- Referee certificates ----------
export interface CertRow { id: number; official_id: number; qualification: string; holder_name: string | null; issued_on: string | null; expires_on: string | null;
  file_type: string | null; file_name: string | null; read_json: string | null; read_ok: number; name_ok: number; checked_by: string | null; checked_at: string | null; created_at: string }
const CERT_COLS = 'id, official_id, qualification, holder_name, issued_on, expires_on, file_type, file_name, read_json, read_ok, name_ok, checked_by, checked_at, created_at';
export const certsOf = (officialId: number) =>
  all<CertRow>(`SELECT ${CERT_COLS} FROM ref_certificates WHERE official_id = ? AND removed_at IS NULL ORDER BY COALESCE(expires_on, '9999') DESC, id DESC`, officialId);
export const certFile = (id: number) => one<{ official_id: number; file: Uint8Array | null; file_type: string | null; file_name: string | null }>(
  'SELECT official_id, file, file_type, file_name FROM ref_certificates WHERE id = ? AND removed_at IS NULL', id);
/** A certificate that a newer one of the same qualification has replaced: no reminders for it. */
const renewed = (c: CertRow, list: CertRow[]) => list.some(o => o.id !== c.id && o.qualification.toLowerCase() === c.qualification.toLowerCase() && (o.expires_on ?? '9999') > (c.expires_on ?? ''));
/** Certificates expiring within a month (or expired) and not renewed: for the referee app's banner. */
export function certsDue(officialId: number) {
  const list = certsOf(officialId);
  return list.filter(c => c.expires_on && daysLeft(c.expires_on)! <= SOON && !renewed(c, list))
    .map(c => ({ id: c.id, qualification: c.qualification, expiresOn: c.expires_on, daysLeft: daysLeft(c.expires_on) }));
}
const MAX_FILE = 5_000_000;
const FILE_TYPES: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
export function addCert(officialId: number, b: Record<string, unknown>) {
  const o = one<{ name: string }>('SELECT name FROM officials WHERE id = ?', officialId); if (!o) throw new Error('Not found.');
  const qualification = String(b.qualification ?? '').trim().slice(0, 120);
  if (!qualification) throw new Error('Please enter the qualification (as on the certificate).');
  const expires = isoDate(b.expires_on), issued = isoDate(b.issued_on);
  if (!expires && b.no_expiry !== 'on') throw new Error('Please enter the expiry date, or tick "No expiry date".');
  const m = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.file ?? ''));
  if (!m) throw new Error('Please choose the certificate (PDF or photo).');
  if (!FILE_TYPES[m[1]]) throw new Error('The certificate must be a PDF or a photo (JPEG, PNG).');
  const bytes = Buffer.from(m[2], 'base64'); if (bytes.length > MAX_FILE) throw new Error('The file is too big: up to 5 MB.');
  const holder = String(b.holder_name ?? '').trim().slice(0, 120) || null;
  const read = readOf(b.read);
  const nameOk = sameName(holder ?? '', o.name);
  // Read without changes: the name matches, and the qualification and expiry are what the certificate says.
  const readOk = nameOk && !!read.qualification && read.qualification === qualification && (read.expiresOn ?? null) === expires && (expires != null);
  const fileName = String(b.file_name ?? '').replace(/[^\w .()-]/g, '').slice(0, 80) || `certificate.${FILE_TYPES[m[1]]}`;
  // The same certificate again (same qualification and expiry): the new upload replaces it.
  run(`UPDATE ref_certificates SET removed_at = ? WHERE official_id = ? AND removed_at IS NULL AND lower(qualification) = lower(?) AND COALESCE(expires_on, '') = COALESCE(?, '')`, nowIso(), officialId, qualification, expires);
  run(`INSERT INTO ref_certificates (official_id, qualification, holder_name, issued_on, expires_on, file, file_type, file_name, read_json, read_ok, name_ok, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, officialId, qualification, holder, issued, expires, bytes, m[1], fileName, JSON.stringify(read).slice(0, 2000), readOk ? 1 : 0, nameOk ? 1 : 0, nowIso());
  return readOk ? 'Certificate saved.' : 'Certificate saved. The referee manager will check it, as some details were entered or changed by hand.';
}
export function removeCert(officialId: number, id: number) {
  run('UPDATE ref_certificates SET removed_at = ? WHERE id = ? AND official_id = ? AND removed_at IS NULL', nowIso(), id, officialId);
  return 'Certificate removed.';
}
export function markCertChecked(id: number, by: string) { run('UPDATE ref_certificates SET checked_by = ?, checked_at = ? WHERE id = ?', by, nowIso(), id); }

const certStatus = (c: CertRow) => c.checked_at ? html`<span class="tag ok">Checked by ${c.checked_by}</span>`
  : c.read_ok ? html`<span class="tag ok">Read from certificate</span>` : html`<span class="tag warn">To check${c.name_ok ? '' : ': name differs'}</span>`;
const expiryCell = (d: string | null) => { const n = daysLeft(d);
  return d ? html`${d}<div class="note ${n! < 0 ? 'bad' : n! <= SOON ? 'warn' : ''}">${expiryText(d)}</div>` : html`<span class="note">No expiry date</span>`; };

/** The table of certificates: the referee's page (remove) and the referee manager's (check). */
export function certTable(list: CertRow[], o: { fileBase: string; removeBase?: string; checkBase?: string }) {
  if (!list.length) return html`<p class="note">No certificates yet.</p>`;
  return html`<table class="list"><thead><tr><th>Qualification</th><th>Name on certificate</th><th>Issued</th><th>Expires</th><th>Status</th><th></th></tr></thead><tbody>
    ${list.map(c => html`<tr${renewed(c, list) ? raw(' class="quiet"') : ''}><td><b>${c.qualification}</b>${renewed(c, list) ? html`<div class="note">Renewed</div>` : ''}</td><td>${c.holder_name ?? ''}</td><td>${c.issued_on ?? ''}</td>
      <td>${expiryCell(c.expires_on)}</td><td>${certStatus(c)}</td>
      <td class="nowrap"><a href="${o.fileBase}/${c.id}/file" target="_blank" rel="noopener">Open</a>
        ${o.checkBase && !c.checked_at && !c.read_ok ? html` · <form class="inline" method="post" action="${o.checkBase}/${c.id}/check"><button class="link">Mark checked</button></form>` : ''}
        ${o.removeBase ? html` · <form class="inline" method="post" action="${o.removeBase}/${c.id}/remove" onsubmit="return confirm('Remove this certificate?')"><button class="link">Remove</button></form>` : ''}</td></tr>`)}
  </tbody></table>`;
}

/** The document form, used for certificates and IDs: choose or photograph, read here, check, save. */
export function scanForm(o: { kind: 'cert' | 'id'; action: string; name: string; subject: string; fields: Raw; button: string; accept: string; hint: string }) {
  return html`<form method="post" action="${o.action}" class="docform" data-docscan="${o.kind}" data-name="${o.name}" data-subject="${o.subject}" data-new="${o.kind === 'cert' ? '/reports/scan/new' : '/scan/new'}">
    <div class="scanbox"><label>${o.hint}<input type="file" accept="${o.accept}" ${o.kind === 'id' ? raw('capture="environment"') : ''} data-scan></label>
      <button type="button" class="ghostbtn" data-phone hidden>Use my phone's camera instead</button>
      <div data-qr hidden></div><p data-status class="mute small"></p></div>
    <input type="hidden" name="read"><input type="hidden" name="file"><input type="hidden" name="file_name">
    <div data-after hidden><ul class="checks" data-checks></ul>${o.fields}<button class="p">${o.button}</button></div>
    <p class="tiny mute">The document is read on this ${o.kind === 'id' ? 'phone or computer; the photo is not kept, only the details below' : 'phone or computer; the certificate file is kept for the referee manager'}.</p>
  </form>
  <script src="/static/qrcode.js"></script><script type="module" src="/static/docscan.js"></script>`;
}
type Raw = ReturnType<typeof raw>;

export const certFields = () => html`
  <label>Qualification<input name="qualification" required maxlength="120" placeholder="e.g. Level 2 Refereeing 15s"></label>
  <label>Name on the certificate<input name="holder_name" maxlength="120"></label>
  <div class="two"><label>Issued on<input type="date" name="issued_on"></label><label>Expires on<input type="date" name="expires_on"></label></div>
  <label class="chk"><input type="checkbox" name="no_expiry"> No expiry date on this certificate</label>`;

// ---------- Players' national IDs ----------
export interface IdRow { id: number; player_id: number; doc_type: string; country: string | null; number: string; surname: string | null; given: string | null;
  birth_date: string | null; expires_on: string | null; read_ok: number; name_ok: number; by_name: string | null; created_at: string }
export const currentId = (playerId: number) => one<IdRow>('SELECT * FROM player_ids WHERE player_id = ? AND replaced_at IS NULL ORDER BY id DESC LIMIT 1', playerId);
export function idsFor(playerIds: number[]) {
  const m = new Map<number, IdRow>(); if (!playerIds.length) return m;
  for (const r of all<IdRow>(`SELECT * FROM player_ids WHERE replaced_at IS NULL AND player_id IN (${inList(playerIds)}) ORDER BY id`, )) m.set(r.player_id, r);
  return m;
}
/** Does a league this club plays in ask for national IDs? */
export const clubNeedsIds = (clubId: number) => !!one(`SELECT 1 FROM teams t JOIN competitions c ON c.id = t.competition_id JOIN organisations o ON o.id = c.organisation_id
  WHERE t.club_id = ? AND o.id_required = 1 LIMIT 1`, clubId);
export const clubCountry = (clubId: number) => one<{ country: string }>('SELECT country FROM clubs WHERE id = ?', clubId)?.country ?? 'ARE';
/** Who may see and add a player's ID: the player and parents (by email), and their club's staff (checked by the caller). */
export const memberOwns = (email: string, playerId: number) =>
  !!one('SELECT 1 FROM players WHERE id = ? AND active = 1 AND (lower(email) = lower(?) OR lower(parent_email) = lower(?) OR lower(parent2_email) = lower(?))', playerId, email, email, email);

export function saveId(playerId: number, b: Record<string, unknown>, byName: string) {
  const p = one<{ first_name: string; last_name: string; club_id: number }>('SELECT first_name, last_name, club_id FROM players WHERE id = ?', playerId);
  if (!p) throw new Error('Not found.');
  const docType = b.doc_type === 'passport' ? 'passport' : 'id';
  const number = String(b.number ?? '').replace(/[\s-]/g, '').toUpperCase().slice(0, 30);
  if (!/^[A-Z0-9]{4,30}$/.test(number)) throw new Error('Please enter the ID number (letters and digits).');
  const expires = isoDate(b.expires_on); if (!expires) throw new Error('Please enter the expiry date.');
  const country = String(b.country ?? '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3) || null;
  if (docType === 'id' && country && country !== clubCountry(p.club_id))
    throw new Error(`This is a ${countryName(country)} ID, but the club plays in ${countryName(clubCountry(p.club_id))}. Use that country's ID, or a passport.`);
  const surname = String(b.surname ?? '').trim().slice(0, 80) || null, given = String(b.given ?? '').trim().slice(0, 80) || null;
  const read = readOf(b.read);
  const nameOk = sameName(`${given ?? ''} ${surname ?? ''}`, `${p.first_name} ${p.last_name}`);
  const readOk = !!read.valid && read.number === number && read.expiresOn === expires;
  run('UPDATE player_ids SET replaced_at = ? WHERE player_id = ? AND replaced_at IS NULL', nowIso(), playerId);
  run(`INSERT INTO player_ids (player_id, doc_type, country, number, surname, given, birth_date, expires_on, read_ok, name_ok, by_name, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, playerId, docType, country, number, surname, given, isoDate(b.birth_date), expires, readOk ? 1 : 0, nameOk ? 1 : 0, byName, nowIso());
  return nameOk ? 'ID saved.' : `ID saved. The name on it doesn't match ${p.first_name} ${p.last_name}: the club will check.`;
}
export const maskId = (n: string) => n.length > 4 ? `${'•'.repeat(Math.min(6, n.length - 4))}${n.slice(-4)}` : n;
export const idFields = (p: { first_name: string; last_name: string }, country: string, cur?: IdRow) => html`
  <div class="two"><label>Document<select name="doc_type"><option value="id">National ID card</option><option value="passport" ${cur?.doc_type === 'passport' ? 'selected' : ''}>Passport</option></select></label>
    <label>Country<select name="country">${countryOptions(cur?.country ?? country)}</select></label></div>
  <div class="two"><label>Given names<input name="given" value="${cur?.given ?? ''}" placeholder="${p.first_name}"></label><label>Surname<input name="surname" value="${cur?.surname ?? ''}" placeholder="${p.last_name}"></label></div>
  <label>ID number<input name="number" required inputmode="text" autocomplete="off"></label>
  <div class="two"><label>Date of birth<input type="date" name="birth_date" value="${cur?.birth_date ?? ''}"></label><label>Expires on<input type="date" name="expires_on" required></label></div>`;

/** The players of a club (or team) whose ID is missing (when required), expired or expiring within a month. */
export function idAlerts(players: { id: number; first_name: string; last_name: string; club_id: number }[]) {
  const ids = idsFor(players.map(p => p.id)), need = new Map<number, boolean>();
  const needs = (c: number) => need.get(c) ?? (need.set(c, clubNeedsIds(c)), need.get(c)!);
  return players.map(p => ({ p, d: ids.get(p.id) ?? null })).filter(({ p, d }) => d ? daysLeft(d.expires_on)! <= SOON : needs(p.club_id))
    .sort((a, b) => (a.d?.expires_on ?? '0000').localeCompare(b.d?.expires_on ?? '0000'));
}
export function idAlertTable(rows: ReturnType<typeof idAlerts>, link: (pid: number) => string) {
  if (!rows.length) return html`<p class="small mute">No IDs missing or expiring in the next month.</p>`;
  const have = rows.filter(r => r.d), missing = rows.filter(r => !r.d);
  return html`${have.length ? html`<table class="t"><thead><tr><th>Player</th><th>Document</th><th>Expires</th></tr></thead><tbody>
    ${have.map(({ p, d }) => html`<tr><td><a href="${link(p.id)}">${p.first_name} ${p.last_name}</a></td>
      <td>${d!.doc_type === 'passport' ? 'Passport' : 'ID'} ${maskId(d!.number)}${d!.name_ok ? '' : html` <span class="tag amb">name differs</span>`}</td>
      <td>${d!.expires_on}<div class="tiny ${daysLeft(d!.expires_on)! < 0 ? 'err' : 'mute'}">${expiryText(d!.expires_on)}</div></td></tr>`)}
  </tbody></table>` : html`<p class="small mute">No IDs expiring in the next month.</p>`}
  ${missing.length ? html`<details class="card"><summary><span class="tag red">Missing</span> ${missing.length} player${missing.length === 1 ? '' : 's'} with no ID on file</summary>
    <p class="small">${missing.map(({ p }, i) => html`${i ? ', ' : ''}<a href="${link(p.id)}">${p.first_name} ${p.last_name}</a>`)}</p></details>` : ''}`;
}

// ---------- Phone hand-off (QR code) ----------
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
export function newScan(kind: string, subject: string, name: string) {
  const token = randomBytes(18).toString('base64url'), key = randomBytes(18).toString('base64url');
  run('DELETE FROM scan_sessions WHERE expires_at < ?', nowIso());
  run('INSERT INTO scan_sessions (token_hash, key_hash, kind, subject, name, created_at, expires_at) VALUES (?,?,?,?,?,?,?)',
    hash(token), hash(key), kind, subject, name, nowIso(), new Date(Date.now() + 30 * 60_000).toISOString());
  return { token, key };
}
export const scanSession = (token: string) => one<{ kind: string; subject: string; name: string; expires_at: string; result: string | null; done_at: string | null; key_hash: string }>(
  'SELECT * FROM scan_sessions WHERE token_hash = ? AND expires_at > ?', hash(token), nowIso());
export function scanPut(token: string, body: unknown) {
  const s = scanSession(token); if (!s) throw new Error('This code has expired. Start again on the computer.');
  if (s.done_at) throw new Error('Already sent.');
  const text = JSON.stringify(body); if (text.length > 7_000_000) throw new Error('Too big.');
  run('UPDATE scan_sessions SET result = ?, done_at = ? WHERE token_hash = ?', text, nowIso(), hash(token));
}
/** The computer collects the result once (then it's deleted). */
export function scanTake(token: string, key: string) {
  const s = one<{ key_hash: string; result: string | null; expires_at: string }>('SELECT key_hash, result, expires_at FROM scan_sessions WHERE token_hash = ?', hash(token));
  if (!s || s.key_hash !== hash(key) || s.expires_at < nowIso()) return { state: 'expired' };
  if (!s.result) return { state: 'waiting' };
  run('DELETE FROM scan_sessions WHERE token_hash = ?', hash(token));
  return { state: 'done', result: JSON.parse(s.result) };
}
export function scanPhonePage(token: string) {
  const s = scanSession(token);
  const body = !s ? html`<h1>Code expired</h1><p>Start again on the computer.</p>` : s.done_at ? html`<h1>Already sent</h1><p>Check the details on the computer.</p>`
    : html`<div data-scanphone data-kind="${s.kind}" data-token="${token}" data-name="${s.name}">
      <h1>${s.kind === 'id' ? 'Photograph the ID' : 'Photograph the certificate'}</h1>
      <p class="small">${s.kind === 'id' ? raw('Take a photo of the side with the lines of capitals and <b>&lt;&lt;&lt;</b> (the back of an ID card, the photo page of a passport). Flat, close, no glare.')
        : 'Take a photo of the whole certificate, or choose its PDF.'}</p>
      <label class="btn p" style="display:block;text-align:center">${s.kind === 'id' ? 'Take the photo' : 'Photo or PDF'}<input type="file" accept="${s.kind === 'id' ? 'image/*' : 'image/*,application/pdf'}" ${s.kind === 'id' ? raw('capture="environment"') : ''} hidden></label>
      <p data-status class="mute small"></p><div data-preview></div><button class="p" data-send hidden style="width:100%">Send to the computer</button>
      <p class="tiny mute">Read on this phone. ${s.kind === 'id' ? 'The photo is not sent or kept; only the details go to the computer.' : 'The certificate goes to the computer for you to save.'}</p></div>
      <script type="module" src="/static/docscan.js"></script>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Scan</title>
    <link rel="stylesheet" href="/static/team.css"></head><body><main>${body.v}</main></body></html>`;
}

// ---------- Expiry reminders (emails 30, 7, 1 and 0 days before) ----------
const STAGES = [0, 1, 7, 30];
const stageFor = (d: number | null) => d == null || d < 0 ? null : STAGES.find(s => d <= s) ?? null;
const when = (d: number) => d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days (${d >= 28 ? 'about a month' : d >= 7 ? 'a week' : 'soon'})`;
async function notice(kind: string, itemId: number, d: number, to: string[], subject: string, text: string, link: string) {
  const stage = stageFor(d); if (stage == null) return 0;
  if (one('SELECT 1 FROM expiry_notices WHERE kind = ? AND item_id = ? AND stage = ?', kind, itemId, stage)) return 0;
  run('INSERT INTO expiry_notices (kind, item_id, stage, sent_at) VALUES (?,?,?,?)', kind, itemId, stage, nowIso());
  for (const t of [...new Set(to.filter(Boolean).map(x => x.toLowerCase()))])
    await sendMail({ to: t, subject, text: `${text}\n\n${link}\n`, html: `<p>${esc(text)}</p><p><a href="${esc(link)}">${esc(link)}</a></p>` }).catch(e => console.error('Expiry email failed:', e));
  return 1;
}
export async function runExpiryNotices(base: string) {
  let sent = 0; const today = todayLocal();
  for (const c of all<CertRow & { email: string; name: string }>(`SELECT ${CERT_COLS.split(', ').map(x => 'c.' + x).join(', ')}, o.email, o.name FROM ref_certificates c JOIN officials o ON o.id = c.official_id
      WHERE c.removed_at IS NULL AND c.expires_on IS NOT NULL AND c.expires_on BETWEEN ? AND date(?, '+31 days')`, today, today)) {
    if (renewed(c, certsOf(c.official_id))) continue;
    const d = daysLeft(c.expires_on, today)!;
    sent += await notice('cert', c.id, d, [c.email], `Your ${c.qualification} certificate expires ${d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`}`,
      `Hello ${c.name}, your World Rugby certificate "${c.qualification}" expires ${when(d)}, on ${c.expires_on}. Renew it with World Rugby (passport.world.rugby) and upload the new certificate in the referee app: Menu → My certificates.`,
      `${base}/reports/certificates`);
  }
  for (const r of all<IdRow & { first_name: string; last_name: string; email: string | null; parent_email: string | null; parent2_email: string | null }>(
      `SELECT i.*, p.first_name, p.last_name, p.email, p.parent_email, p.parent2_email FROM player_ids i JOIN players p ON p.id = i.player_id
       WHERE i.replaced_at IS NULL AND p.active = 1 AND i.expires_on BETWEEN ? AND date(?, '+31 days')`, today, today)) {
    const d = daysLeft(r.expires_on, today)!, doc = r.doc_type === 'passport' ? 'passport' : 'ID';
    sent += await notice('id', r.id, d, [r.email ?? '', r.parent_email ?? '', r.parent2_email ?? ''], `${r.first_name}'s ${doc} expires ${d === 0 ? 'today' : d === 1 ? 'tomorrow' : `in ${d} days`}`,
      `${r.first_name} ${r.last_name}'s ${doc} (ending ${r.number.slice(-4)}) expires ${when(d)}, on ${r.expires_on}. The league needs a valid ${doc} on file: once it is renewed, add the new one on the Team page.`,
      `${base}/team`);
  }
  return sent;
}
export function startExpiryNotices(base: () => string) {
  let last = '';
  const tick = () => { const t = todayLocal(); if (t === last) return; last = t; runExpiryNotices(base()).catch(e => console.error('Expiry notices failed:', e)); };
  setTimeout(tick, 20_000); setInterval(tick, 60 * 60 * 1000);
}

// ---------- A club's colours (its Team page) ----------
export const PALETTES: [string, string, string][] = [
  ['Green', '#0f6b45', '#e8b100'], ['Navy', '#1b2a4a', '#e0b84c'], ['Royal blue', '#1e4fb4', '#ffffff'], ['Sky blue', '#1f7fbf', '#0b2545'],
  ['Maroon', '#7a1f2b', '#d9b45a'], ['Red', '#b3202a', '#1a1a1a'], ['Black and gold', '#151515', '#d4a017'], ['Purple', '#5b2a86', '#f2c14e'],
  ['Teal', '#0e7c7b', '#f4a261'], ['Orange', '#c4510e', '#1d1d1d'],
];
const hexOk = (s: unknown) => /^#[0-9a-f]{6}$/i.test(String(s ?? '')) ? String(s).toLowerCase() : null;
const rgb = (h: string) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const lum = (h: string) => { const c = rgb(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const mix = (h: string, w: string, k: number) => '#' + rgb(h).map((v, i) => Math.round(v + (rgb(w)[i] - v) * k).toString(16).padStart(2, '0')).join('');
export function saveClubColours(clubId: number, b: Record<string, unknown>) {
  const preset = PALETTES.find(([n]) => n === b.palette);
  const c1 = preset ? preset[1] : hexOk(b.colour), c2 = preset ? preset[2] : hexOk(b.colour2);
  if (b.palette === 'default') { run('UPDATE clubs SET colour = NULL, colour2 = NULL WHERE id = ?', clubId); return 'Colours reset to the site\'s.'; }
  if (!c1) throw new Error('Choose a colour.');
  run('UPDATE clubs SET colour = ?, colour2 = ? WHERE id = ?', c1, c2, clubId);
  return 'Club colours saved.';
}
/** CSS for the Team page in the club's colours: readable text on the header, and a lighter shade for dark mode. */
export function clubStyle(clubId: number | null | undefined) {
  if (!clubId) return '';
  const c = one<{ colour: string | null; colour2: string | null }>('SELECT colour, colour2 FROM clubs WHERE id = ?', clubId);
  if (!c?.colour) return '';
  // Light colours (yellow, sky) are darkened for text and buttons so white text stays readable.
  let g = c.colour; for (let i = 0; i < 8 && lum(g) > 0.18; i++) g = mix(g, '#000000', 0.15);
  let gd = c.colour; for (let i = 0; i < 8 && lum(gd) < 0.28; i++) gd = mix(gd, '#ffffff', 0.2);
  const acc = c.colour2 ?? c.colour;
  return `<style>:root{--g:${g};--g2:${mix(g, '#ffffff', 0.88)};--club2:${acc}}header.tb{border-bottom:4px solid ${acc}}
@media (prefers-color-scheme: dark){:root{--g:${gd};--g2:${mix(gd, '#000000', 0.8)}}header.tb{background:${mix(c.colour, '#000000', 0.45)}}}</style><meta name="theme-color" content="${g}">`;
}
export function coloursForm(clubId: number, action: string) {
  const c = one<{ colour: string | null; colour2: string | null }>('SELECT colour, colour2 FROM clubs WHERE id = ?', clubId);
  const cur = PALETTES.find(([, a, b]) => a === c?.colour && b === c?.colour2)?.[0] ?? (c?.colour ? 'custom' : 'default');
  return html`<form method="post" action="${action}" class="colours">
    <p class="small">The Team page (players, parents and team staff) shows the club's colours. League pages keep the league's colours.</p>
    <div class="swatches">${PALETTES.map(([n, a, b]) => html`<label class="sw"><input type="radio" name="palette" value="${n}" ${cur === n ? 'checked' : ''}>
      <span style="background:${a};border-bottom:6px solid ${b}"></span>${n}</label>`)}
      <label class="sw"><input type="radio" name="palette" value="custom" ${cur === 'custom' ? 'checked' : ''}><span style="background:${c?.colour ?? '#888888'};border-bottom:6px solid ${c?.colour2 ?? '#cccccc'}"></span>Own colours</label>
      <label class="sw"><input type="radio" name="palette" value="default" ${cur === 'default' ? 'checked' : ''}><span style="background:#0f6b45"></span>Site colours</label></div>
    <div class="row"><label>Main colour <input type="color" name="colour" value="${c?.colour ?? '#0f6b45'}" style="width:64px;padding:2px"></label>
      <label>Second colour <input type="color" name="colour2" value="${c?.colour2 ?? '#e8b100'}" style="width:64px;padding:2px"></label></div>
    <p class="tiny mute">Own colours: pick them, then tick "Own colours". Light colours are darkened where text sits on them, so it stays readable.</p>
    <button class="p">Save colours</button></form>
    <script>document.querySelectorAll('.colours input[type=color]').forEach(i => i.addEventListener('input', () => { i.form.querySelector('input[value=custom]').checked = true; }));</script>`;
}

/** The referee's certificates page (/reports/certificates). */
export function certificatesPage(officialId: number, msg = '') {
  const o = one<{ name: string }>('SELECT name FROM officials WHERE id = ?', officialId)!;
  const list = certsOf(officialId), due = certsDue(officialId);
  return refFrame(o.name, html`<h1>My World Rugby certificates</h1>
    ${due.map(c => html`<p class="errbox"><b>${c.qualification}</b> ${expiryText(c.expiresOn)}. Renew it with World Rugby and add the new certificate below.</p>`)}
    ${certTable(list, { fileBase: '/reports/certificates', removeBase: '/reports/certificates' })}
    <h2>Add a certificate</h2>
    <p class="note">Download it from World Rugby Passport (passport.world.rugby → your courses) as a PDF, or photograph the paper certificate. It is read here: your name, the qualification and the expiry date are checked against your profile. Reminders come a month, a week and a day before it expires, and on the day.</p>
    ${scanForm({ kind: 'cert', action: '/reports/certificates', name: o.name, subject: `official:${officialId}`, fields: certFields(), button: 'Save the certificate', accept: 'application/pdf,image/*', hint: 'The certificate: PDF or photo' })}`, msg, '/reports/certificates');
}
