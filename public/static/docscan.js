// Wires a document form: choose or photograph the document, read it here, fill in the fields for the person to
// check, and (on a computer) "Use my phone": a QR code opens /scan/<token> on the phone, which reads the document
// and sends the details back to this form. Forms: <form data-docscan="id|cert" data-name="Name on file">.
import { scanId, scanCertificate, compress, fileToDataUrl } from './scan.js';
import { sameName } from './mrz.js';

const $ = (f, s) => f.querySelector(s);
const touch = matchMedia('(pointer: coarse)').matches;

export function fill(form, kind, r, fileData, fileName) {
  const set = (n, v) => { const el = form.elements[n]; if (el && v != null && v !== '') el.value = v; };
  if (kind === 'id') {
    set('surname', r.surname); set('given', r.given); set('number', r.number); set('country', r.country);
    set('birth_date', r.birthDate); set('expires_on', r.expiryDate); set('doc_type', r.type);
  } else {
    set('holder_name', r.name); set('qualification', r.qualification); set('issued_on', r.issuedOn); set('expires_on', r.expiresOn);
    if (form.elements.no_expiry) form.elements.no_expiry.checked = false;
  }
  if (form.elements.read) form.elements.read.value = JSON.stringify(kind === 'id'
    ? { valid: !!r.valid, checks: r.checks, number: r.number, expiresOn: r.expiryDate, surname: r.surname, given: r.given }
    : { name: r.name, qualification: r.qualification, expiresOn: r.expiresOn, expiryFrom: r.expiryFrom, issuedOn: r.issuedOn, worldRugby: r.worldRugby });
  if (fileData && form.elements.file) { form.elements.file.value = fileData; if (form.elements.file_name) form.elements.file_name.value = fileName || ''; }
  form.querySelectorAll('[data-after]').forEach(el => { el.hidden = false; });
  check(form, kind);
}

/** What was read compared with the record: name, expiry, check digits. */
export function check(form, kind) {
  const out = $(form, '[data-checks]'); if (!out) return;
  const name = form.dataset.name || '', read = JSON.parse(form.elements.read?.value || '{}');
  const rows = [];
  if (kind === 'id') {
    const nm = `${form.elements.given?.value || ''} ${form.elements.surname?.value || ''}`;
    rows.push([sameName(nm, name), `Name ${sameName(nm, name) ? 'matches' : "doesn't match"} ${name}`]);
    if (read.checks) rows.push([read.valid, read.valid ? 'Card read: all check digits correct' : 'Some characters may be misread: check the number and dates']);
  } else {
    const nm = form.elements.holder_name?.value || '';
    rows.push([sameName(nm, name), `Name ${sameName(nm, name) ? 'matches your profile' : "doesn't match your profile"} (${name})`]);
    rows.push([!!form.elements.qualification?.value, form.elements.qualification?.value ? 'Qualification found' : 'Qualification not found: please enter it']);
    rows.push([!!read.expiresOn, read.expiresOn ? (read.expiryFrom && read.expiryFrom !== 'date' ? `Expiry worked out from the certificate ("${read.expiryFrom}")` : 'Expiry date read from the certificate') : 'No expiry date found: enter it, or tick "No expiry date"']);
    if (read.worldRugby === false) rows.push([false, "This doesn't look like a World Rugby certificate"]);
  }
  const exp = form.elements.expires_on?.value;
  if (exp && exp < new Date().toISOString().slice(0, 10)) rows.push([false, 'This has already expired']);
  out.innerHTML = rows.map(([ok, t]) => `<li class="${ok ? 'ok' : 'bad'}">${ok ? '✓' : '!'} ${t}</li>`).join('');
}

export function wire(form) {
  const kind = form.dataset.docscan, status = $(form, '[data-status]');
  const say = (t, bad) => { if (status) { status.textContent = t; status.className = bad ? 'err' : 'mute small'; } };
  const input = $(form, 'input[type=file][data-scan]');
  input?.addEventListener('change', async () => {
    const file = input.files[0]; if (!file) return;
    try {
      let r, data = null;
      if (kind === 'id') { r = await scanId(file, say); if (!r) { say("Couldn't find the lines of letters and < at the bottom of the card. Take the photo again, flat and close, or type the details.", true); form.querySelectorAll('[data-after]').forEach(el => { el.hidden = false; }); return; } }
      else { r = await scanCertificate(file, form.dataset.name, say); data = /pdf$/i.test(file.type) || /\.pdf$/i.test(file.name) ? await fileToDataUrl(file) : await compress(file); }
      fill(form, kind, r, data, file.name);
      say(kind === 'id' ? (r.valid ? 'Read. Check the details, then save.' : 'Read, but some characters may be wrong. Check every field.') : 'Read. Check the details, then save.');
    } catch (e) { say(e.message || 'Could not read it. Try again or type the details.', true); form.querySelectorAll('[data-after]').forEach(el => { el.hidden = false; }); }
  });
  form.addEventListener('input', e => { if (e.target.type !== 'file') check(form, kind); });
  // Hand-off to a phone.
  const phone = $(form, '[data-phone]');
  if (phone && !touch) phone.hidden = false;
  phone?.addEventListener('click', async () => {
    phone.disabled = true;
    try {
      const r = await (await fetch(form.dataset.new || '/scan/new', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, subject: form.dataset.subject }) })).json();
      if (!r.token) throw new Error(r.error || 'Could not start.');
      const url = `${location.origin}/scan/${r.token}`, box = $(form, '[data-qr]');
      const q = window.qrcode(0, 'M'); q.addData(url); q.make();
      box.innerHTML = `<div class="qrbox">${q.createSvgTag({ cellSize: 5, margin: 2, scalable: true })}</div><p class="small">Scan this with your phone's camera. Take the photo there; the details come back here. The code works for 30 minutes.</p>`;
      box.hidden = false;
      const poll = setInterval(async () => {
        try {
          const x = await (await fetch(`/scan/${r.token}/result?key=${encodeURIComponent(r.key)}`, { cache: 'no-store' })).json();
          if (x.state === 'done') { clearInterval(poll); box.innerHTML = '<p class="ok">Received from your phone. Check the details, then save.</p>'; fill(form, kind, x.result.read, x.result.file, x.result.fileName); }
          if (x.state === 'expired') { clearInterval(poll); box.innerHTML = '<p class="err">The code expired. Start again.</p>'; phone.disabled = false; }
        } catch { /* try again */ }
      }, 2000);
    } catch (e) { say(e.message, true); phone.disabled = false; }
  });
  if (kind === 'cert') form.elements.no_expiry?.addEventListener('change', e => { if (e.target.checked) form.elements.expires_on.value = ''; });
}

/** The phone side of the hand-off (/scan/<token>): read, show, send back. */
export function wirePhone(root) {
  const kind = root.dataset.kind, token = root.dataset.token, name = root.dataset.name, status = $(root, '[data-status]'), input = $(root, 'input[type=file]');
  const say = (t, bad) => { status.textContent = t; status.className = bad ? 'err' : 'mute small'; };
  input.addEventListener('change', async () => {
    const file = input.files[0]; if (!file) return;
    try {
      let read, data = null;
      if (kind === 'id') { read = await scanId(file, say); if (!read) return say("Couldn't read the lines at the bottom of the card. Take the photo again: flat, close, no glare.", true); }
      else { read = await scanCertificate(file, name, say); data = /pdf$/i.test(file.type) ? await fileToDataUrl(file) : await compress(file); }
      $(root, '[data-preview]').innerHTML = kind === 'id'
        ? `<p><b>${read.given} ${read.surname}</b><br>${read.type === 'passport' ? 'Passport' : 'ID'} ${read.number} · ${read.country}<br>Expires ${read.expiryDate ?? '?'}</p>${read.valid ? '' : '<p class="err">Some characters may be misread: check them on the computer.</p>'}`
        : `<p><b>${read.qualification || 'Qualification not found'}</b><br>${read.name || 'Name not found'}<br>Expires ${read.expiresOn ?? 'not found'}</p>`;
      say('');
      const send = $(root, '[data-send]'); send.hidden = false;
      send.onclick = async () => {
        send.disabled = true;
        const r = await fetch(`/scan/${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ read, file: data, fileName: file.name }) });
        if (r.ok) root.innerHTML = '<h1>Sent</h1><p>The details are on your computer now. Check them there and save.</p>';
        else { send.disabled = false; say((await r.json().catch(() => ({}))).error || 'Could not send. Try again.', true); }
      };
    } catch (e) { say(e.message || 'Could not read it.', true); }
  });
}

document.querySelectorAll('form[data-docscan]').forEach(wire);
const ph = document.querySelector('[data-scanphone]'); if (ph) wirePhone(ph);
