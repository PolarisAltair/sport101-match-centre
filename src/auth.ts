import { randomBytes, scryptSync, timingSafeEqual, createHash, randomInt } from 'node:crypto';
import { one, run, nowIso } from './db.ts';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

export function hashPin(pin: string) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(pin, salt, 32).toString('hex')}`;
}
export function checkPin(pin: string, stored: string) {
  const [salt, hash] = stored.split(':');
  const a = Buffer.from(hash, 'hex'), b = scryptSync(pin, salt, 32);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createSession(opts: { officialId?: number; admin?: boolean; label: string; days: number }) {
  const token = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + opts.days * 86400_000).toISOString();
  run('INSERT INTO sessions (token_hash, official_id, is_admin, label, created_at, expires_at) VALUES (?,?,?,?,?,?)',
    sha(token), opts.officialId ?? null, opts.admin ? 1 : 0, opts.label, nowIso(), expires);
  return { token, expires };
}

export function lookupSession(token: string | undefined) {
  if (!token) return undefined;
  const s = one<{ official_id: number | null; is_admin: number; expires_at: string; label: string | null }>(
    'SELECT official_id, is_admin, expires_at, label FROM sessions WHERE token_hash = ?', sha(token));
  if (!s || s.expires_at < nowIso()) return undefined;
  return { officialId: s.official_id, admin: !!s.is_admin, label: s.label };
}

export function revokeSession(token: string) { run('DELETE FROM sessions WHERE token_hash = ?', sha(token)); }

// Watch pairing: typing an email on a watch is miserable, so the referee
// signs in on the phone, taps "Pair watch" and types 6 digits on the watch.
export function createPairCode(officialId: number) {
  run('DELETE FROM pair_codes WHERE official_id = ? OR expires_at < ?', officialId, nowIso());
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  run('INSERT INTO pair_codes (code, official_id, expires_at) VALUES (?,?,?)',
    code, officialId, new Date(Date.now() + 10 * 60_000).toISOString());
  return code;
}
export function claimPairCode(code: string) {
  const row = one<{ official_id: number; expires_at: string }>('SELECT * FROM pair_codes WHERE code = ?', code);
  if (!row || row.expires_at < nowIso()) return undefined;
  run('DELETE FROM pair_codes WHERE code = ?', code);
  return { ...createSession({ officialId: row.official_id, label: 'watch', days: 180 }), officialId: row.official_id };
}
