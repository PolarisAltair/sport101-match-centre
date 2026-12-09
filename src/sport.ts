// One platform, several sports. The public site shows one sport at a time, chosen by the address:
// netball.sport101.ae shows netball, basketball.… basketball, football.… football (any host starting with the
// sport's name and a dot); every other address shows rugby. The admin, the apps and the school rankings see every sport.
import { AsyncLocalStorage } from 'node:async_hooks';

export type SiteSport = 'rugby' | 'netball' | 'basketball' | 'football' | 'cricket';
export const SITE_SPORTS: SiteSport[] = ['rugby', 'netball', 'basketball', 'football', 'cricket'];
export const SPORT_NAMES: Record<string, string> = { rugby: 'Rugby', netball: 'Netball', basketball: 'Basketball', football: 'Football', cricket: 'Cricket', other: 'Other sport' };

const als = new AsyncLocalStorage<{ sport: SiteSport }>();
export const sportForHost = (host: string | undefined): SiteSport => {
  const h = String(host ?? '').toLowerCase();
  return SITE_SPORTS.find(s => s !== 'rugby' && new RegExp(`^${s}[.-]`).test(h)) ?? 'rugby';
};
/** Called once per request (server.ts): the rest of the request sees this sport. */
export const enterSport = (host: string | undefined) => als.enterWith({ sport: sportForHost(host) });
/** The sport of the public site for this request (rugby outside a request, e.g. scripts and tests). */
export const siteSport = (): SiteSport => als.getStore()?.sport ?? 'rugby';
export const isNetballSite = () => siteSport() === 'netball';
export const isBasketballSite = () => siteSport() === 'basketball';
export const isFootballSite = () => siteSport() === 'football';
export const isCricketSite = () => siteSport() === 'cricket';
/** Sports whose officials are called umpires. */
export const umpireSport = (s = siteSport() as string) => s === 'netball' || s === 'cricket';

const NAMES: Record<SiteSport, string> = {
  rugby: process.env.SITE_NAME ?? 'UAE Rugby Match Centre',
  netball: process.env.NETBALL_SITE_NAME ?? 'UAE Netball Match Centre',
  basketball: process.env.BASKETBALL_SITE_NAME ?? 'UAE Basketball Match Centre',
  football: process.env.FOOTBALL_SITE_NAME ?? 'UAE Football Match Centre',
  cricket: process.env.CRICKET_SITE_NAME ?? 'UAE Cricket Match Centre',
};
export const siteName = () => NAMES[siteSport()];

/** Each sport's site address. Configured URLs win; else app.<domain>, netball.<domain>, basketball.<domain>. */
export function sportUrl(sport: SiteSport, path = '/') {
  const dom = process.env.DOMAIN ?? '';
  const own = { rugby: process.env.RUGBY_URL, netball: process.env.NETBALL_URL, basketball: process.env.BASKETBALL_URL, football: process.env.FOOTBALL_URL, cricket: process.env.CRICKET_URL }[sport];
  if (own) return own + path;
  if (!dom) return '';
  return `https://${sport === 'rugby' ? dom : dom.replace(/^app\./, `${sport}.`)}${path}`;
}
/** The other sports' sites, for the switcher in the header. */
export const otherSports = () => SITE_SPORTS.filter(s => s !== siteSport()).map(s => ({ sport: s, url: sportUrl(s) })).filter(x => x.url);

/** Words that change with the sport, for pages, reports and the apps. */
export function words(rules: { sport?: string; periods?: number }) {
  const nb = rules.sport === 'netball', bb = rules.sport === 'basketball', ck = rules.sport === 'cricket';
  return {
    official: nb || ck ? 'Umpire' : 'Referee',
    period: ck ? 'innings' : nb || bb ? 'quarter' : rules.periods === 2 ? 'half' : 'period',
    periods: ck ? 'innings' : nb || bb ? 'quarters' : rules.periods === 2 ? 'halves' : 'periods',
    start: ck ? 'First ball' : nb ? 'First centre pass' : bb ? 'Tip-off' : 'Kick-off',
    sport: ({ netball: 'Netball', basketball: 'Basketball', football: 'Football', cricket: 'Cricket' } as Record<string, string>)[rules.sport ?? ''] ?? null,
  };
}

// ---------- Keeping sports apart (staff roles, officials, club teams) ----------
/** The sport a competition belongs to, as a key: rugby, netball, basketball, football, cricket, or a placings-only
 *  sport by its name (athletics, swimming…). Rugby 15s and 7s are both rugby. */
export const sportKey = (c: { sport?: string | null; sport_name?: string | null }) =>
  !c.sport || c.sport === 'other' ? (String(c.sport_name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'other') : c.sport;
export const sportLabel = (k: string | null | undefined) => k == null ? 'All sports' : SPORT_NAMES[k] ?? k.replace(/-/g, ' ').replace(/^./, m => m.toUpperCase());
/** Placings-only sports offered in the forms even before a competition of theirs exists. */
export const OTHER_SPORTS = ['athletics', 'swimming'];
