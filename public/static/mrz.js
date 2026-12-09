// Machine-readable zone (MRZ) of ID cards and passports (ICAO 9303): the two or three lines of capitals and "<"
// printed on the back of most national ID cards (TD1, 3 × 30) and the photo page of passports (TD3, 2 × 44).
// Works in the browser and in Node (tests). Corrects the usual OCR slips and checks every check digit.

const W = [7, 3, 1];
const val = c => c === '<' ? 0 : /\d/.test(c) ? Number(c) : c.charCodeAt(0) - 55;
export const checkDigit = s => String([...s].reduce((a, c, i) => a + val(c) * W[i % 3], 0) % 10);

const TO_DIGIT = { O: '0', Q: '0', D: '0', U: '0', I: '1', L: '1', T: '1', Z: '2', S: '5', G: '6', B: '8', A: '4' };
const TO_ALPHA = { 0: 'O', 1: 'I', 2: 'Z', 5: 'S', 6: 'G', 8: 'B', 4: 'A' };
const digits = s => [...s].map(c => TO_DIGIT[c] ?? c).join('');
const alpha = s => [...s].map(c => TO_ALPHA[c] ?? c).join('');

/** Clean a line read by OCR: capitals, digits and "<" only; "K" inside runs of filler is a misread "<". */
function clean(l) {
  let s = l.toUpperCase().replace(/[«‹(\[{]/g, '<').replace(/\s+/g, '').replace(/[^A-Z0-9<]/g, '');
  s = s.replace(/[<K]{3,}/g, m => m.includes('<') ? '<'.repeat(m.length) : m);
  return s;
}
const fit = (s, n) => (s + '<'.repeat(n)).slice(0, n);

/** YYMMDD → YYYY-MM-DD. Expiry dates are in this century; birth dates in the past. */
function date(s, kind) {
  if (!/^\d{6}$/.test(s)) return null;
  let y = Number(s.slice(0, 2)); const m = s.slice(2, 4), d = s.slice(4, 6);
  if (Number(m) < 1 || Number(m) > 12 || Number(d) < 1 || Number(d) > 31) return null;
  const now = new Date().getUTCFullYear() % 100;
  y += kind === 'birth' ? (y > now ? 1900 : 2000) : 2000;
  return `${y}-${m}-${d}`;
}
const names = s => { const [sur, giv = ''] = s.replace(/<+$/, '').split('<<'); const t = x => x.split('<').filter(Boolean).join(' ');
  return { surname: t(alpha(sur)), given: t(alpha(giv)) }; };

function td1(l1, l2, l3) {
  l1 = fit(l1, 30); l2 = fit(l2, 30); l3 = fit(l3, 30);
  const docNo = l1.slice(5, 14), docChk = digits(l1[14]), opt1 = l1.slice(15, 30);
  const dob = digits(l2.slice(0, 6)), dobChk = digits(l2[6]), exp = digits(l2.slice(8, 14)), expChk = digits(l2[14]);
  const checks = { document: checkDigit(docNo) === docChk, birth: checkDigit(dob) === dobChk, expiry: checkDigit(exp) === expChk };
  const n = names(l3);
  // The personal ID number: in the optional field when it holds one (e.g. the UAE's 784-…), else the document number.
  const personal = digits(opt1.replace(/<+$/, '')).replace(/</g, '');
  return { format: 'TD1', type: l1[0] === 'P' ? 'passport' : 'id', country: alpha(l1.slice(2, 5)).replace(/</g, ''),
    number: personal.length >= 8 && /^\d+$/.test(personal) ? personal : docNo.replace(/</g, ''), documentNumber: docNo.replace(/</g, ''),
    birthDate: date(dob, 'birth'), sex: l2[7] === '<' ? '' : l2[7], expiryDate: date(exp, 'expiry'), nationality: alpha(l2.slice(15, 18)).replace(/</g, ''),
    ...n, checks, valid: Object.values(checks).every(Boolean) };
}
function td3(l1, l2) {
  l1 = fit(l1, 44); l2 = fit(l2, 44);
  const docNo = l2.slice(0, 9), docChk = digits(l2[9]);
  const dob = digits(l2.slice(13, 19)), dobChk = digits(l2[19]), exp = digits(l2.slice(21, 27)), expChk = digits(l2[27]);
  const checks = { document: checkDigit(docNo) === docChk, birth: checkDigit(dob) === dobChk, expiry: checkDigit(exp) === expChk };
  return { format: 'TD3', type: 'passport', country: alpha(l1.slice(2, 5)).replace(/</g, ''), number: docNo.replace(/</g, ''), documentNumber: docNo.replace(/</g, ''),
    birthDate: date(dob, 'birth'), sex: l2[20] === '<' ? '' : l2[20], expiryDate: date(exp, 'expiry'), nationality: alpha(l2.slice(10, 13)).replace(/</g, ''),
    ...names(l1.slice(5)), checks, valid: Object.values(checks).every(Boolean) };
}
function td2(l1, l2) {   // 2 × 36: some older ID cards and visas
  l1 = fit(l1, 36); l2 = fit(l2, 36);
  const docNo = l2.slice(0, 9), docChk = digits(l2[9]);
  const dob = digits(l2.slice(13, 19)), dobChk = digits(l2[19]), exp = digits(l2.slice(21, 27)), expChk = digits(l2[27]);
  const checks = { document: checkDigit(docNo) === docChk, birth: checkDigit(dob) === dobChk, expiry: checkDigit(exp) === expChk };
  return { format: 'TD2', type: l1[0] === 'P' ? 'passport' : 'id', country: alpha(l1.slice(2, 5)).replace(/</g, ''), number: docNo.replace(/</g, ''), documentNumber: docNo.replace(/</g, ''),
    birthDate: date(dob, 'birth'), sex: l2[20] === '<' ? '' : l2[20], expiryDate: date(exp, 'expiry'), nationality: alpha(l2.slice(10, 13)).replace(/</g, ''),
    ...names(l1.slice(5)), checks, valid: Object.values(checks).every(Boolean) };
}

/** Find and read an MRZ in OCR text. Returns the best reading (all check digits right if possible), or null. */
export function parseMRZ(text) {
  const lines = String(text).split(/\r?\n/).map(clean).filter(l => l.length >= 26 && l.length <= 48 && /\d/.test(l + '0') && !/^[A-Z]{26,}$/.test(l));
  const tries = [];
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i], b = lines[i + 1], c = lines[i + 2];
    if (b && /^[ACI]/.test(a) && c && a.length <= 34 && b.length <= 34) tries.push(td1(a, b, c));
    if (b && /^P/.test(a) && a.length >= 38) tries.push(td3(a, b));
    if (b && a.length >= 33 && a.length <= 38 && b.length >= 33) tries.push(td2(a, b));
  }
  if (!tries.length) return null;
  const score = r => Object.values(r.checks).filter(Boolean).length + (r.surname ? 0.5 : 0);
  return tries.sort((x, y) => score(y) - score(x))[0];
}

/** Do the names read match the person's name on file? Every word of the shorter name must appear in the other. */
export function sameName(a, b) {
  const w = s => String(s ?? '').toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^A-Z ]/g, ' ').split(/\s+/).filter(x => x.length > 1);
  const x = w(a), y = w(b); if (!x.length || !y.length) return false;
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  return s.every(t => l.includes(t));
}
