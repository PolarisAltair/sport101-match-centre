// Player records in Admin: playing time and discipline per season (every season kept), for club administrators,
// team managers and coaches of the player's club, and league administrators whose competitions the club plays in.
// The medical record stays with the club and its team staff: league administrators see playing time and discipline only.
import { all, one } from './db.ts';
import { html, type Raw } from './html.ts';
import { type Who, canSeePlayers, compSportSql } from './staff.ts';
import { playerRecord } from './teampages.ts';
import { playerMatches, seasonOf, totals, mins } from './playerstats.ts';
import { seasonStartYear, siteSeasonStart } from './season.ts';
import type { PlayerRow } from './community.ts';

const inList = (ids: number[]) => ids.map(Number).join(',') || '0';
/** Clubs whose players' records this person may open (null = every club). */
export function recordClubs(w: Who): number[] | null {
  if (w.authority) return null;
  const ids = new Set<number>([...w.clubs, ...w.managerClubs]);
  // A federation: clubs entered in competitions of its sports.
  if (w.fedSports?.length) for (const c of all(`SELECT DISTINCT t.club_id FROM teams t JOIN competitions c ON c.id = t.competition_id WHERE ${compSportSql(w.fedSports)}`)) ids.add(c.club_id);
  if (w.coachTeams?.length) for (const t of all(`SELECT club_id FROM club_teams WHERE id IN (${inList(w.coachTeams)})`)) ids.add(t.club_id);
  if (w.leagueOrgs.length) for (const c of all(`SELECT DISTINCT t.club_id FROM teams t JOIN competitions c ON c.id = t.competition_id WHERE c.organisation_id IN (${inList(w.leagueOrgs)})`)) ids.add(c.club_id);
  return [...ids];
}
export const usesRecords = (w: Who) => w.authority || !!w.fedSports?.length || w.leagueOrgs.length > 0 || w.clubs.length > 0 || w.managerClubs.length > 0 || !!w.coachTeams?.length;
export function canSeeRecord(w: Who, p: { club_id: number }) {
  const c = recordClubs(w);
  return c === null || c.includes(p.club_id);
}
/** Medical history: the club's administrators, its team managers, and the coaches of its teams. Not league bodies. */
const canSeeMedical = (w: Who, p: { club_id: number; club_team_id?: number | null }) =>
  canSeePlayers(w, p.club_id) || (!!p.club_team_id && !!w.coachTeams?.includes(p.club_team_id)) || !!w.coachTeams?.length && !!one(`SELECT 1 AS k FROM club_teams WHERE club_id = ? AND id IN (${inList(w.coachTeams ?? [])})`, p.club_id);

/** Find a player: by name, within the clubs this person may see. */
export function recordsBody(w: Who, q: { q?: string; club?: string }): Raw {
  const clubs = recordClubs(w);
  const clubList = all<{ id: number; name: string }>(`SELECT id, name FROM clubs ${clubs === null ? '' : `WHERE id IN (${inList(clubs)})`} ORDER BY name`);
  const club = Number(q.club) || 0, term = String(q.q ?? '').trim().slice(0, 60);
  const where = [clubs === null ? '1=1' : `p.club_id IN (${inList(clubs)})`, club ? 'p.club_id = ?' : '1=1', term ? `(p.first_name || ' ' || p.last_name) LIKE ?` : '1=1'];
  const args = [...(club ? [club] : []), ...(term ? [`%${term}%`] : [])];
  const list = club || term ? all<PlayerRow & { club: string; grp: string | null }>(`SELECT p.*, c.name AS club, g.name AS grp FROM players p JOIN clubs c ON c.id = p.club_id LEFT JOIN age_groups g ON g.id = p.age_group_id
    WHERE p.active = 1 AND ${where.join(' AND ')} ORDER BY p.last_name, p.first_name LIMIT 200`, ...args) : [];
  const season = seasonStartYear(new Date(), siteSeasonStart());
  return html`<h1>Player records</h1>
    <p class="note">Playing time and discipline, season by season, for every player of ${clubs === null ? 'every club' : clubs.length === 1 ? 'your club' : 'the clubs you look after'}. Earlier seasons stay available on each player's record.${w.leagueOrgs.length && !w.authority ? ' League bodies see clubs playing in their competitions; medical records stay with the club.' : ''}</p>
    <form class="filters" method="get" action="/admin/players">
      <label>Club or school <select name="club" onchange="this.form.submit()"><option value="">All</option>${clubList.map(c => html`<option value="${c.id}" ${c.id === club ? 'selected' : ''}>${c.name}</option>`)}</select></label>
      <label>Name <input name="q" value="${term}" placeholder="Search by name"></label><button class="small">Find</button></form>
    ${!club && !term ? html`<p class="empty">Choose a club or search by name.</p>` : list.length ? html`<table class="tbl stack"><thead><tr><th class="l">Player</th><th class="l">Club</th><th class="l">Age group</th><th>Apps this season</th><th>Minutes</th><th>Cards</th></tr></thead><tbody>
      ${list.map(p => { const t = totals(playerMatches(p.id).filter(m => seasonOf(m.f.kickoff) === season)); return html`<tr>
        <td class="l" data-label="Player"><span><a href="/admin/players/${p.id}/record"><b>${p.first_name} ${p.last_name}</b></a></span></td><td class="l" data-label="Club"><span>${p.club}</span></td><td class="l" data-label="Age group"><span>${p.grp ?? ''}</span></td>
        <td data-label="Apps"><span>${t.apps}</span></td><td data-label="Minutes"><span>${t.timed ? mins(t.ms) : t.apps ? '–' : '0'}</span></td>
        <td data-label="Cards"><span>${t.yellow ? `${t.yellow} Y ` : ''}${t.red ? `${t.red} R` : ''}</span></td></tr>`; })}</tbody></table>
      ${list.length === 200 ? html`<p class="note">First 200 shown: narrow the search.</p>` : ''}` : html`<p class="empty">No players found.</p>`}`;
}

/** One player's record in Admin. Returns undefined when not allowed, null when there is no such player. */
export function recordBody(w: Who, id: number, season?: number): Raw | null | undefined {
  const p = one<PlayerRow & { club: string; club_team_id: number | null }>('SELECT p.*, c.name AS club FROM players p JOIN clubs c ON c.id = p.club_id WHERE p.id = ?', id);
  if (!p) return null;
  if (!canSeeRecord(w, p)) return undefined;
  const r = playerRecord(p, season, `/admin/players/${id}/record`, { medical: canSeeMedical(w, p), club: p.club });
  return html`<p class="crumb"><a href="/admin/players?club=${p.club_id}">← Player records</a>${canSeePlayers(w, p.club_id) ? html` · <a href="/admin/players/${id}">Player details</a>` : ''}</p><div class="record">${r.body}</div>`;
}
