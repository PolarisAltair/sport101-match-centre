// Reading documents in the browser, on the phone or computer that took or chose them: nothing is sent anywhere to be
// read. ID cards and passports: the machine-readable zone (MRZ) by OCR (Tesseract). Certificates: the PDF's text
// (pdf.js), or OCR of a photo or scanned PDF. The libraries (~7 MB, cached) load only when something is scanned.
import { parseMRZ } from './mrz.js';
import { readCertificate } from './certread.js';

const V = '/static/vendor';
let tess, worker, whitelist = null;
function loadScript(src) { return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('Could not load the reader. Check the connection and try again.')); document.head.append(s); }); }
async function ocrWorker(mrz) {
  if (!tess) { await loadScript(`${V}/tesseract/tesseract.min.js`); tess = window.Tesseract; }
  if (!worker) worker = await tess.createWorker('eng', 1, { workerPath: `${V}/tesseract/worker.min.js`, corePath: `${V}/tesseract/core`, langPath: `${V}/tesseract/lang`, gzip: true });
  const wl = mrz ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<' : '';
  if (wl !== whitelist) { await worker.setParameters({ tessedit_char_whitelist: wl, tessedit_pageseg_mode: mrz ? '6' : '3', preserve_interword_spaces: '0' }); whitelist = wl; }
  return worker;
}

/** A picture file → canvas (turned upright from the camera's EXIF), at most maxW pixels wide. */
export async function toCanvas(file, maxW = 2000) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const k = Math.min(1, maxW / bmp.width), c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); return c;
}
/** Part of a canvas (fractions of its height), in black and white (Otsu threshold), enlarged for small text. */
function prepare(src, top = 0, bottom = 1, scale = 1) {
  const y = Math.round(src.height * top), h = Math.round(src.height * (bottom - top));
  const c = document.createElement('canvas'); c.width = Math.round(src.width * scale); c.height = Math.round(h * scale);
  const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, y, src.width, h, 0, 0, c.width, c.height);
  const im = g.getImageData(0, 0, c.width, c.height), d = im.data, hist = new Array(256).fill(0), lum = new Uint8Array(d.length / 4);
  for (let i = 0; i < lum.length; i++) { lum[i] = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000; hist[lum[i]]++; }
  let sum = 0, sumB = 0, wB = 0, best = 0, thr = 128; for (let i = 0; i < 256; i++) sum += i * hist[i];
  for (let t = 0; t < 256; t++) { wB += hist[t]; if (!wB) continue; const wF = lum.length - wB; if (!wF) break; sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; thr = t; } }
  for (let i = 0; i < lum.length; i++) { const v = lum[i] > thr ? 255 : 0; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = v; }
  g.putImageData(im, 0, 0); return c;
}

/** Read an ID card (MRZ side) or a passport photo page. Returns the MRZ reading (may have failed checks) or null. */
export async function scanId(file, step = () => {}) {
  step('Loading the reader…'); const w = await ocrWorker(true);
  const src = await toCanvas(file, 2000); let best = null;
  const score = r => r ? Object.values(r.checks).filter(Boolean).length : -1;
  // The MRZ is at the bottom of the card or page; try there first, then the whole picture, then the picture turned round.
  const tries = [[0.45, 1, 1], [0.3, 1, 1], [0, 1, 1], [0.55, 1, 1.5]];
  for (const [i, [t, b, s]] of tries.entries()) {
    step(`Reading the card… (${i + 1}/${tries.length + 1})`);
    const r = parseMRZ((await w.recognize(prepare(src, t, b, s))).data.text);
    if (score(r) > score(best)) best = r; if (best?.valid) return best;
  }
  step('Reading the card…'); const rot = document.createElement('canvas'); rot.width = src.width; rot.height = src.height;
  const g = rot.getContext('2d'); g.translate(src.width, src.height); g.rotate(Math.PI); g.drawImage(src, 0, 0);
  const r = parseMRZ((await w.recognize(prepare(rot, 0.3, 1, 1))).data.text); if (score(r) > score(best)) best = r;
  return best;
}

async function pdfText(file, step) {
  step('Opening the PDF…');
  const pdfjs = await import(`${V}/pdfjs/pdf.min.mjs`); pdfjs.GlobalWorkerOptions.workerSrc = `${V}/pdfjs/pdf.worker.min.mjs`;
  const doc = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise; let text = '';
  for (let p = 1; p <= Math.min(doc.numPages, 3); p++) {
    const page = await doc.getPage(p), tc = await page.getTextContent(), rows = new Map();
    for (const it of tc.items) { if (!it.str?.trim()) continue; const y = Math.round(it.transform[5] / 3); (rows.get(y) ?? rows.set(y, []).get(y)).push(it); }
    text += [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, its]) => its.sort((a, b) => a.transform[4] - b.transform[4]).map(i => i.str).join(' ')).join('\n') + '\n';
  }
  if (text.replace(/\s/g, '').length > 30) return { text, image: null };
  // A scanned PDF (a picture, no text): draw the first page and read it.
  const page = await doc.getPage(1), vp = page.getViewport({ scale: 2.5 }), c = document.createElement('canvas');
  c.width = vp.width; c.height = vp.height; await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  return { text: null, image: c };
}

/** Read a certificate (PDF or photo). Returns what was found plus the text, for the referee to check. */
export async function scanCertificate(file, profileName, step = () => {}) {
  let text = null, canvas = null;
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) ({ text, image: canvas } = await pdfText(file, step));
  else canvas = await toCanvas(file, 2400);
  if (text == null) { step('Loading the reader…'); const w = await ocrWorker(false); step('Reading the certificate…'); text = (await w.recognize(prepare(canvas, 0, 1, 1))).data.text; }
  return { ...readCertificate(text, profileName), text };
}

/** A photo made smaller for storing (JPEG, at most 1600 px), as a data URL. */
export async function compress(file, maxW = 1600) {
  const c = await toCanvas(file, maxW); return c.toDataURL('image/jpeg', 0.82);
}
export const fileToDataUrl = file => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(file); });
