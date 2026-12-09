// Nightly copy of the database (a consistent snapshot via VACUUM INTO),
// keeping the last 14. Enabled when BACKUP_DIR is set (it is in Docker).
import { mkdirSync, readdirSync, unlinkSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { db } from './db.ts';

export function backupNow(dir = process.env.BACKUP_DIR!) {
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const file = join(dir, `match-centre-${stamp}.db`);
  if (existsSync(file)) unlinkSync(file);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const old = readdirSync(dir).filter(f => /^match-centre-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().slice(0, -14);
  for (const f of old) unlinkSync(join(dir, f));
  return file;
}

export function startBackups() {
  const dir = process.env.BACKUP_DIR;
  if (!dir) return;
  let last = '';
  const tick = () => {
    const today = new Date().toISOString().slice(0, 10);
    if (today === last) return;
    try { console.log('Backup written:', backupNow(dir)); last = today; }
    catch (e) { console.error('Backup failed:', e); }
  };
  tick();                              // one on start-up
  setInterval(tick, 60 * 60 * 1000);   // then check hourly; writes once a day
}

if (import.meta.url === `file://${process.argv[1]}`) console.log('Backup written:', backupNow(process.env.BACKUP_DIR ?? 'backups'));
