// ListenBrainz read endpoints for Stats. The user token only goes to
// api.listenbrainz.org. Stats endpoints answer 204 while the stats for a range
// have not been computed yet; that reads as an empty list. Parsers are pure.

import { LB_API } from '../scrobbler/listenbrainz';
import { Entry, Batch } from './history';
import { TopAlbum, TopArtist, TopTrack, UserInfo } from './lastfm';
import { Period, lbRange } from './periods';
import { Throttle } from './throttle';

type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export const LISTENS_PAGE = 1000;
const TOP_COUNT = 50;

const list = (x: unknown): any[] => (Array.isArray(x) ? x : []);
const num = (x: unknown) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };

/** Cover Art Archive thumbnail for a release, when LB knows one. */
export function caaCover(r: any): string | undefined {
  const mbid = r?.caa_release_mbid;
  const id = r?.caa_id;
  return mbid && id ? `https://coverartarchive.org/release/${mbid}/${id}-250.jpg` : undefined;
}

export function parseArtists(body: any): TopArtist[] {
  return list(body?.payload?.artists)
    .map(a => ({ name: String(a?.artist_name ?? ''), plays: num(a?.listen_count) }))
    .filter(a => a.name);
}

export function parseReleases(body: any): TopAlbum[] {
  return list(body?.payload?.releases)
    .map(r => ({ name: String(r?.release_name ?? ''), artist: String(r?.artist_name ?? ''), plays: num(r?.listen_count), image: caaCover(r) }))
    .filter(r => r.name && r.artist);
}

export function parseRecordings(body: any): TopTrack[] {
  return list(body?.payload?.recordings)
    .map(r => ({ name: String(r?.track_name ?? ''), artist: String(r?.artist_name ?? ''), plays: num(r?.listen_count), image: caaCover(r) }))
    .filter(r => r.name && r.artist);
}

export function parseListens(body: any): Entry[] {
  return list(body?.payload?.listens)
    .map(l => [num(l?.listened_at), String(l?.track_metadata?.artist_name ?? ''), String(l?.track_metadata?.track_name ?? '')] as Entry)
    .filter(e => e[0] > 0 && e[1] && e[2]);
}

/** Start of the first period with listens in an all-time listening-activity response, or null. */
export function firstActivity(body: any): number | null {
  const xs = list(body?.payload?.listening_activity).filter(a => num(a?.listen_count) > 0).map(a => num(a?.from_ts)).filter(t => t > 0);
  return xs.length ? Math.min(...xs) : null;
}

export class LbReadError extends Error {
  constructor(message: string, public status: number) { super(message); this.name = 'LbReadError'; }
}

export interface LbReader {
  info(): Promise<UserInfo>;
  topArtists(p: Period): Promise<TopArtist[]>;
  topAlbums(p: Period): Promise<TopAlbum[]>;
  topTracks(p: Period): Promise<TopTrack[]>;
  window(from: number, to: number, limit?: number): Promise<Batch>;
}

export function lbReader(fetchFn: FetchFn, throttle: Throttle, token: string, user: string, signal?: AbortSignal): LbReader {
  const u = encodeURIComponent(user);
  const get = async (path: string, attempt = 0): Promise<any> => {
    try {
      return await throttle.run(async () => {
        const res = await fetchFn(`${LB_API}${path}`, { headers: { Authorization: `Token ${token}` }, signal });
        if (res.status === 204) return null;
        const b = await res.json().catch(() => null);
        if (!res.ok) throw new LbReadError(b?.error || `ListenBrainz HTTP ${res.status}`, res.status);
        return b;
      }, signal);
    } catch (e) {
      if (e instanceof LbReadError && (e.status === 429 || e.status >= 500) && attempt < 2) {
        await new Promise(r => setTimeout(r, 2000 * (attempt + 1)));
        return get(path, attempt + 1);
      }
      throw e;
    }
  };
  const stats = (kind: string, p: Period) => get(`/stats/user/${u}/${kind}?range=${lbRange(p)}&count=${TOP_COUNT}`);
  return {
    info: async () => {
      const count = await get(`/user/${u}/listen-count`);
      const act = await get(`/stats/user/${u}/listening-activity?range=all_time`).catch(() => null);
      return { name: user, total: num(count?.payload?.count), since: firstActivity(act) };
    },
    topArtists: p => stats('artists', p).then(parseArtists),
    topAlbums: p => stats('releases', p).then(parseReleases),
    topTracks: p => stats('recordings', p).then(parseRecordings),
    window: async (from, to, limit = LISTENS_PAGE) => {
      // max_ts is exclusive. Only max_ts is sent (older servers refuse both
      // bounds); the lower bound is applied here, and a page that reaches
      // below it means the window is exhausted.
      const raw = parseListens(await get(`/user/${u}/listens?max_ts=${to + 1}&count=${limit}`));
      const entries = raw.filter(e => e[0] >= from);
      return { entries, full: raw.length >= limit && entries.length === raw.length };
    },
  };
}
