// A clean start for the live league: empties the database except the few things named below, then makes the
// Sport101 administrator's staff account. Run it once, on the live site, after the demo copy has been made.
//
//   node --disable-warning=ExperimentalWarning src/fresh-start.ts list    shows what stays and what goes (changes nothing)
//   node --disable-warning=ExperimentalWarning src/fresh-start.ts apply   backs up the database, then empties it
//
// Options (with both commands):
//   --keep-org "DASSA,RCM"                 league bodies / federations to keep (by short name or full name)
//   --keep-official emil@example.org       referee accounts to keep (comma-separated emails)
//   --admin info@sport101.ae               the Sport101 administrator's staff login (an invite email is sent)
//   --admin-name "Sport101"                their name
//
// Kept besides those: the site settings (season, sign-in, fees, the push keys, finished one-time updates) and the
// marketing site's enquiries. Everything else goes: competitions, matches, clubs, schools, players, venues,
// staff logins, viewers, Match Comms recordings. Match numbers start again from 1, so pair any test watch again.
import { mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { db, all, one, run, nowIso } from './db.ts';
import { voiceDir } from './voice.ts';

const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? String(process.argv[i + 1] ?? '') : ''; };
const list = (k: string) => arg(k).split(',').map(s => s.trim()).filter(Boolean);

/** Tables kept whole. */
const KEEP_WHOLE = new Set(['settings', 'leads']);

export function plan(keepOrgNames: string[], keepOfficials: string[]) {
  const orgs = all<{ id: number; name: string; short: string; kind: string }>('SELECT id, name, short, kind FROM organisations');
  const want = keepOrgNames.map(s => s.toLowerCase());
  const keepOrgs = orgs.filter(o => want.includes(o.short.toLowerCase()) || want.includes(o.name.toLowerCase()));
  const missingOrgs = keepOrgNames.filter(n => !keepOrgs.some(o => o.short.toLowerCase() === n.toLowerCase() || o.name.toLowerCase() === n.toLowerCase()));
  const offs = keepOfficials.map(e => one<{ id: number; name: string; email: string }>('SELECT id, name, email FROM officials WHERE lower(email) = lower(?)', e));
  const keepOffs = offs.filter(Boolean) as { id: number; name: string; email: string }[];
  const missingOffs = keepOfficials.filter((e, i) => !offs[i]);
  const tables = all<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).map(t => t.name);
  const counts = tables.map(t => ({ table: t, rows: (one<{ n: number }>(`SELECT COUNT(*) AS n FROM "${t}"`)!.n) })).filter(c => c.rows > 0);
  return { keepOrgs, missingOrgs, keepOffs, missingOffs, tables, counts };
}

function backup() {
  const dir = process.env.BACKUP_DIR ?? join(dirname(process.env.DB_FILE ?? 'data/match-centre.db'), '..', 'backups');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `before-fresh-start-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  return file;
}

/** Empties everything but the kept rows. Returns foreign-key problems left (should be none). */
export function apply(keepOrgIds: number[], keepOfficialIds: number[], tables: string[]) {
  const o = keepOrgIds.length ? keepOrgIds.join(',') : '-1';
  const f = keepOfficialIds.length ? keepOfficialIds.join(',') : '-1';
  const cols = (t: string) => all<{ name: string }>(`PRAGMA table_info("${t}")`).map(c => c.name);
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    for (const t of tables) {
      if (KEEP_WHOLE.has(t)) continue;
      if (t === 'organisations') { run(`DELETE FROM organisations WHERE id NOT IN (${o})`); continue; }
      if (t === 'organisation_sports') { run(`DELETE FROM organisation_sports WHERE organisation_id NOT IN (${o})`); continue; }
      if (t === 'officials') { run(`DELETE FROM officials WHERE id NOT IN (${f})`); continue; }
      // An official's own sports and levels stay with them; their sessions, pairings, matches and fees go.
      if (t === 'official_sports' && cols(t).includes('official_id')) { run(`DELETE FROM official_sports WHERE official_id NOT IN (${f})`); continue; }
      run(`DELETE FROM "${t}"`);
    }
    // One-time records of demo data added (nothing left to remove).
    run(`DELETE FROM settings WHERE key LIKE 'demo%'`);
    // Kept officials: nothing they pointed to is left (home club, organisation), so clear those links.
    const offCols = cols('officials');
    for (const c of offCols.filter(c => /_id$/.test(c))) run(`UPDATE officials SET "${c}" = NULL WHERE "${c}" IS NOT NULL`);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); db.exec('PRAGMA foreign_keys = ON'); throw e; }
  const problems = all('PRAGMA foreign_key_check');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec('VACUUM');
  return problems;
}

/** The Sport101 administrator: a staff login with the platform_admin role. */
export function makeAdmin(email: string, name: string) {
  let u = one<{ id: number }>('SELECT id FROM users WHERE lower(email) = lower(?)', email);
  if (!u) { run('INSERT INTO users (email, name, active, created_at) VALUES (?,?,1,?)', email.toLowerCase(), name, nowIso()); u = one('SELECT id FROM users WHERE lower(email) = lower(?)', email)!; }
  if (!one(`SELECT 1 FROM user_roles WHERE user_id = ? AND role = 'platform_admin'`, u.id))
    run(`INSERT INTO user_roles (user_id, role, scope_id, scope_kind, created_at, created_by) VALUES (?, 'platform_admin', NULL, NULL, ?, 'fresh-start')`, u.id, nowIso());
  return u.id;
}

if (process.argv[1]?.endsWith('fresh-start.ts')) {
  const cmd = process.argv[2];
  const keepOrg = list('--keep-org'), keepOff = list('--keep-official');
  const admin = arg('--admin'), adminName = arg('--admin-name') || 'Sport101';
  if (!['list', 'apply'].includes(cmd ?? '')) { console.log('Use "list" or "apply" (see the top of src/fresh-start.ts).'); process.exit(1); }
  const p = plan(keepOrg, keepOff);
  console.log('Kept:');
  for (const x of p.keepOrgs) console.log(`  body: ${x.name} (${x.short}, ${x.kind})`);
  for (const x of p.keepOffs) console.log(`  referee: ${x.name} <${x.email}>`);
  console.log('  site settings and marketing enquiries' + (admin ? `\n  new Sport101 administrator: ${admin}` : ''));
  if (p.missingOrgs.length) console.log(`  NOT FOUND (check the name): ${p.missingOrgs.join(', ')}`);
  if (p.missingOffs.length) console.log(`  NOT FOUND (check the email): ${p.missingOffs.join(', ')}`);
  const other = all<{ name: string; short: string }>('SELECT name, short FROM organisations').filter(x => !p.keepOrgs.some(k => k.short === x.short));
  console.log('\nRemoved: everything else, including ' + [
    other.length ? `bodies ${other.map(x => x.short).join(', ')}` : '',
    ...p.counts.filter(c => !KEEP_WHOLE.has(c.table) && !['organisations', 'organisation_sports'].includes(c.table)).map(c => `${c.table} (${c.rows})`),
  ].filter(Boolean).join(', ') + '.');
  if (cmd === 'list') { console.log('\nNothing changed. Run "apply" with the same options to do it.'); process.exit(0); }
  if (p.missingOrgs.length || p.missingOffs.length) { console.log('\nStopped: fix the names above first.'); process.exit(1); }
  if (!admin) { console.log('\nStopped: give --admin <email> for the Sport101 administrator.'); process.exit(1); }
  const file = backup();
  console.log(`\nCopy of the database before: ${file}`);
  const problems = apply(p.keepOrgs.map(x => x.id), p.keepOffs.map(x => x.id), p.tables);
  if (problems.length) console.log('Warning, links left pointing nowhere:', JSON.stringify(problems.slice(0, 10)));
  const vdir = voiceDir();
  if (existsSync(vdir)) { rmSync(vdir, { recursive: true, force: true }); console.log('Match Comms recordings removed.'); }
  const uid = makeAdmin(admin, adminName);
  const base = process.env.PUBLIC_URL ?? (process.env.DOMAIN ? `https://${process.env.DOMAIN}` : 'https://app.sport101.ae');
  const { emailPasswordLink } = await import('./staff.ts');
  try { await emailPasswordLink(uid, 'invite', base, 'Sport101'); console.log(`Invite email sent to ${admin}: open it to choose a password, then sign in at ${base}/login.`); }
  catch (e) { console.log(`Could not send the invite email (${(e as Error).message}). Use "Forgot password" at ${base}/login with ${admin}.`); }
  console.log('Done: the live site starts afresh.');
}
