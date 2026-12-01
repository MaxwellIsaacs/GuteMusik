// Last.fm read-only methods for Stats. They need only the API key and the
// user name the scrobbler saved (never the shared secret or session key),
// and both only go to ws.audioscrobbler.com. Parsers are pure.

import { LASTFM_API } from '../scrobbler/lastfm';
import { Entry, Batch } from './history';
import { Period, lastfmPeriod } from './periods';
import { Throttle } from './throttle';

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface TopArtist { name: string; plays: number; image?: string }
export interface TopAlbum { name: string; artist: string; plays: number; image?: string }
export interface TopTrack { name: string; artist: string; plays: number; image?: string }
export interface UserInfo { name: string; total: number; since: number | null }

export const RECENT_PAGE = 200;
export const TOP_LIMIT = 50;

/** Last.fm serves this star for every artist image now; treat it as no image. */
const PLACEHOLDER_HASH = '2a96cbd8b46e442fc41c2b86b821562f';

const list = (x: unknown): any[] => (Array.isArray(x) ? x : x ? [x] : []);
const num = (x: unknown) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
const text = (x: any): string => (typeof x === 'string' ? x : String(x?.['#text'] ?? x?.name ?? ''));

/** The largest real image, or undefined. */
export function pickImage(images: unknown): string | undefined {
  const xs = list(images).map(i => String(i?.['#text'] ?? '')).filter(u => u && !u.includes(PLACEHOLDER_HASH));
  return xs[xs.length - 1] || undefined;
}

export function parseUserInfo(body: any): UserInfo {
  const u = body?.user ?? {};
  const reg = num(u.registered?.unixtime ?? u.registered?.['#text']);
  return { name: String(u.name ?? ''), total: num(u.playcount), since: reg > 0 ? reg : null };
}

export function parseTopArtists(body: any): TopArtist[] {
  return list(body?.topartists?.artist)
    .map(a => ({ name: String(a?.name ?? ''), plays: num(a?.playcount), image: pickImage(a?.image) }))
    .filter(a => a.name);
}

export function parseTopAlbums(body: any): TopAlbum[] {
  return list(body?.topalbums?.album)
    .map(a => ({ name: String(a?.name ?? ''), artist: text(a?.artist), plays: num(a?.playcount), image: pickImage(a?.image) }))
    .filter(a => a.name && a.artist);
}

export function parseTopTracks(body: any): TopTrack[] {
  return list(body?.toptracks?.track)
    .map(t => ({ name: String(t?.name ?? ''), artist: text(t?.artist), plays: num(t?.playcount), image: pickImage(t?.image) }))
    .filter(t => t.name && t.artist);
}

/** Scrobbles of a recent-tracks page (the "now playing" row has no date and is skipped). */
export function parseRecent(body: any): { entries: Entry[]; total: number; albums: string[] } {
  const rows = list(body?.recenttracks?.track).filter(t => t?.date?.uts && t?.['@attr']?.nowplaying !== 'true');
  return {
    entries: rows.map(t => [num(t.date.uts), text(t.artist), String(t.name ?? '')] as Entry).filter(e => e[0] > 0 && e[1] && e[2]),
    albums: rows.map(t => text(t.album)),
    total: num(body?.recenttracks?.['@attr']?.total),
  };
}

export function url(params: Record<string, string>): string {
  return `${LASTFM_API}?${new URLSearchParams({ ...params, format: 'json' }).toString()}`;
}

export class LastfmReadError extends Error {
  constructor(message: string, public code: number | null, public retry: boolean) { super(message); this.name = 'LastfmReadError'; }
}

export interface LastfmReader {
  info(): Promise<UserInfo>;
  topArtists(p: Period): Promise<TopArtist[]>;
  topAlbums(p: Period): Promise<TopAlbum[]>;
  topTracks(p: Period): Promise<TopTrack[]>;
  window(from: number, to: number, limit?: number): Promise<Batch & { total: number }>;
}

export function lastfmReader(fetchFn: FetchFn, throttle: Throttle, apiKey: string, user: string, signal?: AbortSignal): LastfmReader {
  const get = async (params: Record<string, string>, attempt = 0): Promise<any> => {
    const body = await throttle.run(async () => {
      const res = await fetchFn(url({ ...params, user, api_key: apiKey }), { signal });
      const b = await res.json().catch(() => null);
      if (b && typeof b.error === 'number') {
        // 8 operation failed, 11 offline, 16 temporary, 29 rate limit: worth a retry.
        throw new LastfmReadError(b.message || `Last.fm error ${b.error}`, b.error, [8, 11, 16, 29].includes(b.error));
      }
      if (!res.ok || !b) throw new LastfmReadError(`Last.fm HTTP ${res.status}`, null, res.status === 429 || res.status >= 500);
      return b;
    }, signal).catch(async e => {
      if (e instanceof LastfmReadError && e.retry && attempt < 2) {
        await new Promise(r => setTimeout(r, 1500 * (attempt + 1)));
        return get(params, attempt + 1);
      }
      throw e;
    });
    return body;
  };
  return {
    info: () => get({ method: 'user.getInfo' }).then(parseUserInfo),
    topArtists: p => get({ method: 'user.getTopArtists', period: lastfmPeriod(p), limit: String(TOP_LIMIT) }).then(parseTopArtists),
    topAlbums: p => get({ method: 'user.getTopAlbums', period: lastfmPeriod(p), limit: String(TOP_LIMIT) }).then(parseTopAlbums),
    topTracks: p => get({ method: 'user.getTopTracks', period: lastfmPeriod(p), limit: String(TOP_LIMIT) }).then(parseTopTracks),
    window: async (from, to, limit = RECENT_PAGE) => {
      const r = parseRecent(await get({ method: 'user.getRecentTracks', from: String(from), to: String(to), limit: String(limit), page: '1' }));
      // `total` counts the whole window; fall back to "a full page" when it is missing.
      const full = r.total > 0 ? r.total > r.entries.length : r.entries.length >= limit;
      return { entries: r.entries, full, total: r.total };
    },
  };
}
