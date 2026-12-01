import { Album, Artist, Track } from '../types';
import { SubsonicAPI } from './subsonic';
import { SpotifyCall } from './library/types';
import { toAlbum, toArtist, toTrack } from './library/spotifySource';
import { albumKey } from './library/normalize';

// ─── Config policy (labelled choices, not observed values) ────────────
/** policy: cards per shelf; one row of a wide window plus scroll room. */
export const SHELF_SIZE = 20;
/** policy: how many artists the "new from your artists" fan-out queries (one request each). */
export const RELEASE_ARTISTS = 10;
/** policy: a release counts as "new" for this many months. */
export const RELEASE_WINDOW_MONTHS = 6;
/** policy: page size for /artists/{id}/albums; the same page size getArtist uses. */
export const ARTIST_ALBUMS_LIMIT = 50;
/** policy: cached shelves younger than this are shown without a refetch. */
export const STALE_MS = 10 * 60 * 1000;

export type ShelfId =
  | 'jumpBackIn'
  | 'topArtists'
  | 'topTracks'
  | 'newFromArtists'
  | 'newReleases'
  | 'heavyRotation'
  | 'recentlyAdded'
  | 'randomPicks'
  // Opt-in / derived shelves (see homeLayout OPT_IN_SHELVES). Only recentlyLiked is fetched;
  // pinned comes from the layout, spotlight and decadePick from the merged library.
  | 'pinned'
  | 'recentlyLiked'
  | 'spotlight'
  | 'decadePick';

/** Shelves loadDiscover fetches (the rest are derived locally, no requests). */
export const FETCHED_SHELVES: ShelfId[] = [
  'jumpBackIn', 'topArtists', 'topTracks', 'newFromArtists', 'newReleases',
  'heavyRotation', 'recentlyAdded', 'randomPicks', 'recentlyLiked',
];

export interface Shelves {
  jumpBackIn: Album[];
  topArtists: Artist[];
  topTracks: Track[];
  newFromArtists: Album[];
  newReleases: Album[];
  heavyRotation: Album[];
  recentlyAdded: Album[];
  randomPicks: Album[];
  recentlyLiked: Track[];
}

type AnyObj = Record<string, any>;

// ─── Pure mapping ───────────────────────────────────────────────────

/** Drops later items whose id or normalized artist+title was already seen. */
export function dedupeAlbums(albums: Album[]): Album[] {
  const ids = new Set<string>();
  const keys = new Set<string>();
  const out: Album[] = [];
  for (const a of albums) {
    const key = albumKey(a);
    if (ids.has(a.id) || keys.has(key)) continue;
    ids.add(a.id);
    keys.add(key);
    out.push(a);
  }
  return out;
}

/** /me/player/recently-played: the albums of the played tracks, most recent first, once each. */
export function recentlyPlayedAlbums(res: AnyObj | null | undefined): Album[] {
  const items: AnyObj[] = Array.isArray(res?.items) ? res!.items : [];
  const albums = items
    .map(i => i?.track?.album)
    .filter((a): a is AnyObj => !!a && !!a.id)
    .map(toAlbum);
  return dedupeAlbums(albums);
}

/** /me/top/artists */
export function topArtists(res: AnyObj | null | undefined): Artist[] {
  const items: AnyObj[] = Array.isArray(res?.items) ? res!.items : [];
  return items.filter(a => a && a.id).map(toArtist);
}

/** /me/top/tracks; local files have no playable id and are dropped. */
export function topTracks(res: AnyObj | null | undefined): Track[] {
  const items: AnyObj[] = Array.isArray(res?.items) ? res!.items : [];
  return items.filter(t => t && t.id && !t.is_local).map(t => toTrack(t));
}

/** /browse/new-releases */
export function newReleases(res: AnyObj | null | undefined): Album[] {
  const items: AnyObj[] = Array.isArray(res?.albums?.items) ? res!.albums.items : [];
  return dedupeAlbums(items.filter(a => a && a.id).map(toAlbum));
}

/** "2024" | "2024-05" | "2024-05-17" → "YYYY-MM-DD" (start of the period), or null. */
export function releaseDay(date: unknown): string | null {
  if (typeof date !== 'string') return null;
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(date);
  if (!m) return null;
  return `${m[1]}-${m[2] ?? '01'}-${m[3] ?? '01'}`;
}

/** The YYYY-MM-DD that is `months` before `now`. */
export function cutoffDay(now: Date, months: number): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, now.getUTCDate()));
  return d.toISOString().slice(0, 10);
}

/**
 * Releases (raw Spotify simplified albums, any number of artists' pages) on or
 * after `cutoff`, newest first, deduped (features show up under several artists).
 */
export function recentReleases(raw: AnyObj[], cutoff: string, limit: number): Album[] {
  const dated = raw
    .filter(a => a && a.id)
    .map(a => ({ a, day: releaseDay(a.release_date) }))
    .filter((x): x is { a: AnyObj; day: string } => x.day !== null && x.day >= cutoff)
    .sort((x, y) => (x.day < y.day ? 1 : x.day > y.day ? -1 : 0));
  return dedupeAlbums(dated.map(x => toAlbum(x.a))).slice(0, limit);
}

/** Bare Spotify artist ids to fan out over: top artists first, then followed ones, unique, at most n. */
export function pickReleaseArtists(top: Artist[], followed: Artist[], n: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const spotifyIdOf = (a: Artist): string | undefined => {
    if (a.id.startsWith('spotify:artist:')) return a.id.slice('spotify:artist:'.length);
    const alt = a.alternates?.find(r => r.source === 'spotify');
    if (!alt) return undefined;
    return alt.id.startsWith('spotify:artist:') ? alt.id.slice('spotify:artist:'.length) : alt.id;
  };
  for (const a of [...top, ...followed]) {
    const id = spotifyIdOf(a);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    if (out.length >= n) break;
  }
  return out;
}

/** Alternates a then b (a first), deduped, capped. Mixes the sources in a shared shelf. */
export function interleaveAlbums(a: Album[], b: Album[], limit: number): Album[] {
  const mixed: Album[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (i < a.length) mixed.push(a[i]);
    if (i < b.length) mixed.push(b[i]);
  }
  return dedupeAlbums(mixed).slice(0, limit);
}

/** /me/tracks items ({ added_at, track }) → liked tracks with their like time. */
export function likedSpotifyTracks(res: AnyObj | null | undefined): { track: Track; at: string }[] {
  const items: AnyObj[] = Array.isArray(res?.items) ? res!.items : [];
  return items
    .filter(i => i?.track?.id && !i.track.is_local)
    .map(i => ({ track: { ...toTrack(i.track), liked: true }, at: typeof i.added_at === 'string' ? i.added_at : '' }));
}

/** Liked tracks from both sources, newest like first (undated last), once per id, capped. */
export function mergeLiked(lists: { track: Track; at: string }[][], limit: number): Track[] {
  const all = lists.flat().filter(x => x.track && x.track.id);
  const ms = (at: string) => { const t = Date.parse(at); return Number.isNaN(t) ? -Infinity : t; };
  all.sort((a, b) => ms(b.at) - ms(a.at));
  const seen = new Set<string>();
  const out: Track[] = [];
  for (const x of all) {
    if (seen.has(x.track.id)) continue;
    seen.add(x.track.id);
    out.push(x.track);
    if (out.length >= limit) break;
  }
  return out;
}

const tagNavidrome = (a: Album): Album => ({ ...a, source: 'navidrome' });

// ─── Loading ────────────────────────────────────────────────────────

export interface DiscoverDeps {
  /** Spotify Web API caller, or null when Spotify is not signed in. */
  spotify: SpotifyCall | null;
  /** Navidrome client, or null when not connected. */
  navidrome: SubsonicAPI | null;
  /** Followed / library artists (merged), used to widen the release fan-out. */
  followed: Artist[];
  now?: Date;
  /** Only fetch these shelves (the visible ones). Default: every fetched shelf. */
  only?: ShelfId[];
}

/** Shelves that the given sources can fill (the others are not rendered at all). */
export function shelvesFor(hasSpotify: boolean, hasNavidrome: boolean, hasPins = false): ShelfId[] {
  const out: ShelfId[] = [];
  if (hasPins) out.push('pinned');
  if (hasSpotify || hasNavidrome) out.push('jumpBackIn');
  if (hasSpotify) out.push('topArtists', 'topTracks', 'newFromArtists', 'newReleases');
  if (hasNavidrome) out.push('heavyRotation', 'recentlyAdded', 'randomPicks');
  if (hasSpotify || hasNavidrome) out.push('recentlyLiked', 'spotlight', 'decadePick');
  return out;
}

/**
 * Starts every wanted shelf at once and reports each as it lands. A failed
 * request empties its shelf (which then hides). Request budget per full load:
 * Spotify 5 + RELEASE_ARTISTS (recently-played, top artists, top tracks,
 * new-releases, liked tracks, one /artists/{id}/albums per picked artist);
 * Navidrome 4 getAlbumList2 calls + getStarred2. `deps.only` drops the
 * requests of shelves that are not on screen (newFromArtists still needs the
 * top-artists call, which then also fills topArtists).
 */
export async function loadDiscover(
  deps: DiscoverDeps,
  onShelf: <K extends keyof Shelves>(id: K, items: Shelves[K]) => void,
): Promise<void> {
  const { spotify, navidrome } = deps;
  const now = deps.now ?? new Date();
  const safe = <T>(p: Promise<T>, fallback: T): Promise<T> => p.catch(() => fallback);
  const jobs: Promise<unknown>[] = [];
  const want = (id: ShelfId) => !deps.only || deps.only.includes(id);

  if (want('recentlyLiked')) {
    const sp = spotify
      ? safe(spotify(`/me/tracks?limit=${SHELF_SIZE}`).then(likedSpotifyTracks), [])
      : Promise.resolve([]);
    const nd = navidrome
      ? safe(Promise.resolve().then(() => navidrome.getStarredSongsDated())
          .then(xs => xs.map(x => ({ ...x, track: { ...x.track, source: 'navidrome' as const } }))), [])
      : Promise.resolve([]);
    jobs.push(Promise.all([sp, nd]).then(lists => onShelf('recentlyLiked', mergeLiked(lists, SHELF_SIZE))));
  }

  if (want('jumpBackIn')) {
  const spRecent = spotify
    ? safe(spotify(`/me/player/recently-played?limit=${SHELF_SIZE}`).then(recentlyPlayedAlbums), [] as Album[])
    : Promise.resolve([] as Album[]);
  const ndRecent = navidrome
    ? safe(navidrome.getAlbumList('recent', SHELF_SIZE).then(xs => xs.map(tagNavidrome)), [] as Album[])
    : Promise.resolve([] as Album[]);
  jobs.push(Promise.all([spRecent, ndRecent]).then(([s, n]) => onShelf('jumpBackIn', interleaveAlbums(s, n, SHELF_SIZE))));
  }

  if (spotify) {
    const needTop = want('topArtists') || want('newFromArtists');
    const top = needTop
      ? safe(spotify(`/me/top/artists?time_range=medium_term&limit=${SHELF_SIZE}`).then(topArtists), [] as Artist[])
      : Promise.resolve([] as Artist[]);
    if (needTop) jobs.push(top.then(a => onShelf('topArtists', a)));
    if (want('topTracks')) jobs.push(safe(spotify(`/me/top/tracks?time_range=short_term&limit=${SHELF_SIZE}`).then(topTracks), [] as Track[])
      .then(t => onShelf('topTracks', t)));
    if (want('newReleases')) jobs.push(safe(spotify(`/browse/new-releases?limit=${SHELF_SIZE}`).then(newReleases), [] as Album[])
      .then(a => onShelf('newReleases', a)));
    if (want('newFromArtists')) jobs.push(top.then(async artists => {
      const ids = pickReleaseArtists(artists, deps.followed, RELEASE_ARTISTS);
      const pages = await Promise.all(ids.map(id =>
        safe(spotify(`/artists/${id}/albums?include_groups=album,single&limit=${ARTIST_ALBUMS_LIMIT}`)
          .then(r => (Array.isArray(r?.items) ? r.items : []) as AnyObj[]), [] as AnyObj[])));
      onShelf('newFromArtists', recentReleases(pages.flat(), cutoffDay(now, RELEASE_WINDOW_MONTHS), SHELF_SIZE));
    }));
  }

  if (navidrome) {
    const list = (type: 'frequent' | 'newest' | 'random', id: 'heavyRotation' | 'recentlyAdded' | 'randomPicks') =>
      want(id) && jobs.push(safe(navidrome.getAlbumList(type, SHELF_SIZE).then(xs => xs.map(tagNavidrome)), [] as Album[])
        .then(a => onShelf(id, a)));
    list('frequent', 'heavyRotation');
    list('newest', 'recentlyAdded');
    list('random', 'randomPicks');
  }

  await Promise.all(jobs);
}

// ─── Session cache (stale-while-revalidate) ─────────────────────────

export interface CachedShelves { shelves: Partial<Shelves>; at: number }
const cache = new Map<string, CachedShelves>();

/** Cache key: which sources (and which server) the shelves came from. */
export function cacheKey(hasSpotify: boolean, serverUrl: string | null): string {
  return `sp:${hasSpotify ? 1 : 0}|nd:${serverUrl ?? ''}`;
}

export function getCached(key: string): CachedShelves | undefined {
  return cache.get(key);
}

export function putCached(key: string, value: CachedShelves): void {
  cache.set(key, value);
}

type ShelfListener = <K extends keyof Shelves>(id: K, items: Shelves[K]) => void;
/** Per cache key: the shelves being fetched right now, and the loads fetching them. */
const inflight = new Map<string, { ids: Set<ShelfId>; loads: Set<Promise<void>> }>();
const listeners = new Map<string, Set<ShelfListener>>();

/** Listen for shelves landing under `key` (from any revalidation). Returns the unsubscribe. */
export function subscribeShelves(key: string, fn: ShelfListener): () => void {
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  set.add(fn);
  return () => { set!.delete(fn); };
}

/** The wanted shelves that a fresh cache entry lacks (a shelf just switched on). */
export function missingShelves(entry: CachedShelves | undefined, wanted: ShelfId[]): ShelfId[] {
  return wanted.filter(id => FETCHED_SHELVES.includes(id) && (entry?.shelves as Record<string, unknown> | undefined)?.[id] === undefined);
}

/**
 * Refetches `ids` (default: every fetched shelf) for `key`, skipping shelves a
 * running load already covers. Old shelves stay in the cache (and on screen)
 * until their replacement lands; the load keeps filling the cache if the view
 * unmounts meanwhile. `full` marks the entry fresh when done; a top-up of
 * missing shelves keeps the entry's age.
 */
export function revalidateShelves(key: string, deps: DiscoverDeps, ids: ShelfId[] = FETCHED_SHELVES, full = true): Promise<void> {
  let run = inflight.get(key);
  if (!run) inflight.set(key, (run = { ids: new Set(), loads: new Set() }));
  const todo = ids.filter(id => FETCHED_SHELVES.includes(id) && !run!.ids.has(id));
  if (todo.length === 0) return Promise.all(run.loads).then(() => undefined);
  todo.forEach(id => run!.ids.add(id));
  const put = (id: ShelfId, items: unknown) => {
    const prev = cache.get(key);
    cache.set(key, { shelves: { ...(prev?.shelves ?? {}), [id]: items }, at: prev?.at ?? 0 });
  };
  const p = loadDiscover({ ...deps, only: todo }, (id, items) => {
    put(id, items);
    listeners.get(key)?.forEach(l => l(id, items));
  })
    .then(() => {
      const prev = cache.get(key);
      if (full || !prev?.at) cache.set(key, { shelves: prev?.shelves ?? {}, at: Date.now() });
    })
    .finally(() => {
      todo.forEach(id => run!.ids.delete(id));
      run!.loads.delete(p);
      if (run!.loads.size === 0 && inflight.get(key) === run) inflight.delete(key);
    });
  run.loads.add(p);
  return p;
}

export function isRevalidating(key: string): boolean {
  return (inflight.get(key)?.loads.size ?? 0) > 0;
}

export function isStale(entry: CachedShelves | undefined, now = Date.now()): boolean {
  return !entry || now - entry.at > STALE_MS;
}
