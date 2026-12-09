// At full time, the match report goes to everyone who looks after either team or
// the competition: team managers, club administrators, the competition's league
// administrators and the referee managers. The link opens the full-names report
// after they sign in, so no player details travel in the email itself.
import { sportOfComp } from './staff.ts';
import { all, one, nowIso } from './db.ts';
import { getFixture, timeline, summary } from './derive.ts';
import { fmtDateTime, SITE } from './html.ts';
import { sendMail } from './mail.ts';
import { getSetting, setSetting } from './viewers.ts';

export function reportRecipients(fixtureId: number): { email: string; name: string }[] {
  const f = getFixture(fixtureId);
  if (!f) return [];
  const entries = all('SELECT id, club_id, club_team_id FROM teams WHERE id IN (?, ?)', f.home_team_id, f.away_team_id);
  const clubTeams = entries.map(e => e.club_team_id).filter(Boolean);
  const groups = clubTeams.length ? all(`SELECT DISTINCT age_group_id FROM club_teams WHERE id IN (${clubTeams.map(() => '?').join(',')}) AND age_group_id IS NOT NULL`, ...clubTeams).map(g => g.age_group_id) : [];
  const org = one('SELECT organisation_id FROM competitions WHERE id = ?', f.competition_id)?.organisation_id;
  // Only this sport's referee managers and league administrators (or those of every sport).
  const sp = sportOfComp(f.competition_id);
  const conds: string[] = [`(r.role = 'referee_manager' AND (r.sport IS NULL OR r.sport = ?))`]; const p: any[] = [sp];
  if (org) { conds.push(`(r.role = 'league_admin' AND r.scope_id = ? AND (r.sport IS NULL OR r.sport = ?))`); p.push(org, sp); }
  const clubs = entries.map(e => e.club_id);
  conds.push(`(r.role = 'club_admin' AND r.scope_id IN (${clubs.map(() => '?').join(',')}))`); p.push(...clubs);
  if (clubTeams.length) { conds.push(`(r.role = 'team_manager' AND r.scope_kind = 'team' AND r.scope_id IN (${clubTeams.map(() => '?').join(',')}))`); p.push(...clubTeams); }
  if (groups.length) { conds.push(`(r.role = 'team_manager' AND r.scope_kind = 'group' AND r.scope_id IN (${groups.map(() => '?').join(',')}) AND (r.sport IS NULL OR r.sport = ?))`); p.push(...groups, sp); }
  return all(`SELECT DISTINCT u.email, u.name FROM user_roles r JOIN users u ON u.id = r.user_id WHERE u.active = 1 AND (${conds.join(' OR ')}) ORDER BY u.email`, ...p);
}

/** Sends the report emails. Never throws: a failed email must not undo a submitted match. */
export async function sendMatchReport(fixtureId: number, baseUrl: string, log: (e: unknown) => void = () => {}) {
  try {
    const f = getFixture(fixtureId)!;
    const tl = timeline(f); const s = summary(f, tl);
    const cards = tl.filter(e => e.type === 'card').length;
    const key = `report_sent:${fixtureId}`;
    const updated = !!getSetting(key);
    const subject = `${updated ? 'Corrected match report' : 'Match report'}: ${f.home} ${s.home}–${s.away} ${f.away}`;
    const link = `${baseUrl}/admin/fixtures/${f.id}/report.pdf`;
    const page = `${baseUrl}/admin/fixtures/${f.id}`;
    const lines = [
      `${f.competition} ${f.season}`, `${fmtDateTime(f.kickoff)}${f.venue ? `, ${f.venue}` : ''}`, `Referee: ${f.referee ?? 'not recorded'}`, '',
      `${f.home} ${s.home} (${s.homeTries} tries)`, `${f.away} ${s.away} (${s.awayTries} tries)`,
      cards ? `${cards} card${cards === 1 ? '' : 's'} shown. The referee's card reports are due within 2 hours.` : 'No cards.',
      ...(updated ? ['', 'This replaces the earlier report: the match record was corrected.'] : []),
    ];
    for (const to of reportRecipients(fixtureId)) {
      await sendMail({ to: to.email, subject,
        text: `Hello ${to.name},\n\nThe referee has submitted the match report.\n\n${lines.join('\n')}\n\nMatch report with full names (PDF, sign in first):\n${link}\n\nMatch page in the admin:\n${page}\n\n--\n${SITE}. You receive this because you manage a team or competition in this match.\n`,
        html: `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:16px;line-height:1.5;color:#16201b;max-width:520px">
          <p style="font-weight:700;color:#0f6b45">${SITE}</p><p>Hello ${to.name.replace(/[<>&]/g, '')},</p><p>The referee has submitted the match report.</p>
          <p style="font-size:22px;font-weight:800;margin:8px 0">${f.home.replace(/[<>&]/g, '')} ${s.home}–${s.away} ${f.away.replace(/[<>&]/g, '')}</p>
          <p style="color:#5d6a63">${lines.filter((l, i) => i < 3 || i > 5).map(l => l.replace(/[<>&]/g, '')).join('<br>')}</p>
          <p><a href="${link}" style="display:inline-block;background:#0f6b45;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:8px">Open the match report (PDF)</a></p>
          <p style="font-size:13px;color:#5d6a63">You'll be asked to sign in first. You receive this because you manage a team or competition in this match.</p></div>` });
    }
    setSetting(key, nowIso());
  } catch (e) { log(e); }
}
