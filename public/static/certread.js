// Reads a World Rugby certificate's text (from a PDF, or OCR of a photo): the holder's name, the qualification,
// the date issued and the expiry date. Works in the browser and in Node (tests). Anything not found is left empty
// for the referee to fill in.
import { sameName } from './mrz.js';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const mon = s => MONTHS.findIndex(m => m.startsWith(String(s).toLowerCase().slice(0, 3))) + 1;
const iso = (y, m, d) => (y < 100 ? (y += 2000) : y) && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;

/** Every date in the text, with where it was found. Day-first for numeric dates (as used outside the US). */
export function findDates(text) {
  const out = [];
  const add = (re, f) => { for (const m of text.matchAll(re)) { const d = f(m); if (d) out.push({ date: d, at: m.index, text: m[0] }); } };
  const M = '(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)';
  add(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${M}\\.?,?\\s+(\\d{4})\\b`, 'gi'), m => iso(+m[3], mon(m[2]), +m[1]));
  add(new RegExp(`\\b${M}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'gi'), m => iso(+m[3], mon(m[1]), +m[2]));
  add(/\b(\d{4})-(\d{2})-(\d{2})\b/g, m => iso(+m[1], +m[2], +m[3]));
  add(/\b(\d{1,2})[/.](\d{1,2})[/.](\d{4}|\d{2})\b/g, m => iso(+m[3], +m[2], +m[1]));
  return out.sort((a, b) => a.at - b.at);
}

const QUALS = [
  /World Rugby\s+(Level\s*\d[^\n]{0,60})/i,
  /\b(Level\s*\d\s*[-–:]?\s*(?:Introduction to\s+)?(?:Match\s+)?(?:Officiating|Refereeing|Referee|Match Officials?|Coaching|Coach|Strength and Conditioning|First Aid)[^\n]{0,40})/i,
  /\b((?:Introduction to\s+)?Match Officiating[^\n]{0,40})/i,
  /\b(First Aid in Rugby[^\n]{0,30})/i,
  /\b(Concussion(?: Management)?(?: for the General Public| for Medical Practitioners)?[^\n]{0,20})/i,
  /\b(Laws of (?:the Game|Rugby)[^\n]{0,30})/i,
  /\b(Rugby Ready[^\n]{0,20})/i,
  /\b(Keep Rugby Clean[^\n]{0,20})/i,
  /\b(Sevens (?:Refereeing|Officiating)[^\n]{0,30})/i,
];
const tidy = s => s.replace(/\s+/g, ' ').replace(/[.,;:\s]+$/, '').replace(/\s+(on|dated?|issued|awarded|valid)\b.*$/i, '').trim();

/** Read a certificate. profileName: the referee's name on file, used to find and check the holder's name. */
export function readCertificate(text, profileName = '') {
  const t = String(text).replace(/\r/g, '');
  const lines = t.split('\n').map(l => l.trim()).filter(Boolean);
  // Qualification.
  let qualification = '';
  // World Rugby's own certificates: "has successfully completed the online programme:" then the course on the next line.
  const after = /(?:successfully\s+)?completed(?:\s+the)?(?:\s+online)?(?:\s+(?:programme|program|course|module|training))?\s*:?\s*\n+\s*([^\n]{3,80})/i.exec(t);
  if (after && !/^on\b|^this day/i.test(after[1].trim())) qualification = tidy(after[1]);
  if (!qualification) for (const re of QUALS) { const m = re.exec(t); if (m) { qualification = tidy(m[1]); break; } }
  if (!qualification) { const m = /(?:completed|awarded|achieved|passed)\s+(?:the\s+)?([^\n]{6,70})/i.exec(t); if (m) qualification = tidy(m[1]); }
  // Holder's name: their name on file if it appears, else the line after "certify that", "awarded to"…
  let name = '';
  if (profileName) name = lines.find(l => sameName(l.replace(/^(this is to certify that|awarded to|presented to)\s*/i, ''), profileName) && l.length < 60) ?? '';
  if (!name) { const m = /(?:certify that|certifies that)\s*\n+\s*([^\n]{3,60})/i.exec(t); if (m) name = m[1].trim(); }
  if (!name) {
    const m = /(?:certify that|certifies that|awarded to|presented to|issued to|name[:\s])\s*\n?\s*([A-Z][A-Za-z'’.\- ]{3,50})/i.exec(t);
    if (m) name = m[1].replace(/\s+(has|who|for)\b.*$/i, '').trim();
  }
  name = name.replace(/^(this is to certify that|awarded to|presented to)\s*/i, '').trim();
  // Dates: expiry next to "valid until", "expires"…; issued next to "issued", "completed", "date"; else the earliest.
  const dates = findDates(t);
  const near = (re) => { let best = null;
    for (const m of t.matchAll(re)) { const d = dates.find(x => x.at >= m.index && x.at - m.index < 60); if (d) best ??= d; }
    return best; };
  const expiry = near(/valid\s+(?:until|to|through|thru)|expir(?:es|y|ation)(?:\s+date)?|renew(?:al)?\s+(?:by|date)|valid\s+till/gi);
  const issued = near(/issued|completed|awarded|date of (?:issue|completion|award)|\bdate\b|\bon\b/gi);
  const issuedOn = issued && issued !== expiry ? issued.date : dates.find(d => d !== expiry)?.date ?? null;
  // "valid for two years": the expiry is worked out from the date completed.
  let expiresOn = expiry?.date ?? null, expiryFrom = expiresOn ? 'date' : null;
  const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  const valid = /valid\s+for\s+(\d+|one|two|three|four|five)\s+(year|month)s?/i.exec(t);
  if (!expiresOn && valid && issuedOn) {
    const n = Number(valid[1]) || NUM[valid[1].toLowerCase()], d = new Date(issuedOn + 'T00:00:00Z');
    if (/year/i.test(valid[2])) d.setUTCFullYear(d.getUTCFullYear() + n); else d.setUTCMonth(d.getUTCMonth() + n);
    expiresOn = d.toISOString().slice(0, 10); expiryFrom = `valid for ${valid[1]} ${valid[2].toLowerCase()}${n > 1 ? 's' : ''}`;
  }
  return { name, qualification, issuedOn, expiresOn, expiryFrom, nameMatches: profileName ? sameName(name, profileName) : null,
    worldRugby: /world\s*rugby/i.test(t) };
}
