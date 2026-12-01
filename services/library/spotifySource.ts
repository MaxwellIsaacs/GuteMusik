import { Album, Artist, Playlist, Track } from '../../types';
import { PLACEHOLDER_COVER } from '../../utils/placeholders';
import { parseSpotifyUri, spotifyUri, SpotifyKind } from './ids';
import { spotifyReleaseType } from './releaseType';
import {
  AlbumDetail,
  ArtistDetail,
  LibrarySource,
  PlaylistDetail,
  SearchResults,
  SpotifyCall,
  StarredItems,
} from './types';

// policy: 40 pages x 50 = 2000 items per list; a bound so a huge library cannot stall startup
export const MAX_PAGES = 40;

/** Max URIs per /me/library and /me/library/contains call (Spotify Web API limit). */
export const LIBRARY_URI_CHUNK = 40;

/** Spotify's documented maximum `limit` for /search since Feb 2026. */
export const SEARCH_LIMIT = 10;
/** Policy: an artist page lists at most this many /artists/{id}/albums pages (50 each). Appears On for a much-featured artist can run to thousands. */
export const ARTIST_ALBUM_MAX_PAGES = 4;
export const ARTIST_ALBUM_GROUPS = 'album,single,appears_on,compilation';

export interface TrackContext {
  album?: string;
  albumId?: string;
  cover?: string;
}

interface SpotifyImage { url: string; width?: number | null; height?: number | null }
type AnyObj = Record<string, any>;

function images(x: AnyObj | null | undefined): SpotifyImage[] {
  return Array.isArray(x?.images) ? x!.images.filter((i: SpotifyImage | null) => i && i.url) : [];
}

/** Largest image (Spotify orders largest first), or undefined. */
function largestImage(x: AnyObj | null | undefined): string | undefined {
  return images(x)[0]?.url;
}

/** Second image (the ~300px one) else the first. */
function mediumImage(x: AnyObj | null | undefined): string | undefined {
  const imgs = images(x);
  return (imgs[1] ?? imgs[0])?.url;
}

function uriOf(x: AnyObj, kind: SpotifyKind): string {
  if (typeof x.uri === 'string' && x.uri) return x.uri;
  return spotifyUri(kind, String(x.id));
}

/** Accepts a `spotify:<kind>:<id>` URI or a bare Spotify id; returns the bare id. */
function bareId(id: string): string {
  return parseSpotifyUri(id)?.id ?? id;
}

function formatDuration(ms: unknown): string {
  const total = typeof ms === 'number' && ms > 0 ? Math.floor(ms / 1000) : 0;
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function toTrack(t: AnyObj, ctx?: TrackContext): Track {
  const artists: AnyObj[] = Array.isArray(t.artists) ? t.artists.filter(Boolean) : [];
  const album: AnyObj | undefined = t.album ?? undefined;
  return {
    id: uriOf(t, 'track'),
    title: t.name ?? '',
    artist: artists.map(a => a.name).filter(Boolean).join(', '),
    artistId: artists[0] ? uriOf(artists[0], 'artist') : undefined,
    artists: artists.filter(a => a.name).map(a => ({ name: a.name, id: uriOf(a, 'artist') })),
    album: album?.name ?? ctx?.album ?? '',
    albumId: album ? uriOf(album, 'album') : ctx?.albumId,
    duration: formatDuration(t.duration_ms),
    bitrate: '320',
    format: 'Spotify',
    liked: false,
    cover: (album && mediumImage(album)) ?? ctx?.cover,
    source: 'spotify',
  };
}

export function toAlbum(a: AnyObj): Album {
  const artist: AnyObj | undefined = Array.isArray(a.artists) ? a.artists.find(Boolean) : undefined;
  return {
    id: uriOf(a, 'album'),
    title: a.name ?? '',
    artist: artist?.name ?? '',
    artistId: artist ? uriOf(artist, 'artist') : undefined,
    year: typeof a.release_date === 'string' && a.release_date ? a.release_date.slice(0, 4) : undefined,
    trackCount: typeof a.total_tracks === 'number' ? a.total_tracks : 0,
    size: 'medium',
    cover: largestImage(a) ?? PLACEHOLDER_COVER,
    source: 'spotify',
  };
}

export function toArtist(a: AnyObj): Artist {
  return {
    id: uriOf(a, 'artist'),
    name: a.name ?? '',
    genre: Array.isArray(a.genres) && a.genres.length ? a.genres[0] : '',
    albumCount: 0,
    cover: largestImage(a) ?? PLACEHOLDER_COVER,
    desc: '',
    source: 'spotify',
  };
}

export function toPlaylist(p: AnyObj): Playlist {
  return {
    id: uriOf(p, 'playlist'),
    title: p.name ?? '',
    desc: p.description ?? '',
    count: p.items?.total ?? p.tracks?.total ?? 0,
    cover: largestImage(p) ?? PLACEHOLDER_COVER,
    source: 'spotify',
    readOnly: true,
  };
}

interface Page { items?: unknown[] | null; next?: string | null }

/**
 * Follows `next` from `firstPath` until null or `maxPages` (default MAX_PAGES) pages. `pick` extracts the
 * page object from a response (e.g. `r => r.artists` for /me/following). Null
 * entries (removed items) are dropped.
 */
export async function paginate<T = AnyObj>(
  call: SpotifyCall,
  firstPath: string,
  pick: (response: any) => Page | null | undefined = r => r,
  maxPages = MAX_PAGES,
): Promise<T[]> {
  const out: T[] = [];
  let path: string | null | undefined = firstPath;
  for (let i = 0; path && i < maxPages; i++) {
    const page = pick(await call(path));
    if (!page) break;
    for (const item of page.items ?? []) if (item != null) out.push(item as T);
    path = page.next;
  }
  return out;
}

function chunk<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

function urisParam(uris: string[]): string {
  return uris.map(encodeURIComponent).join(',');
}

function is403(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('403');
}

export function createSpotifySource(call: SpotifyCall): LibrarySource {
  /** Saved state per URI via /me/library/contains, 40 per call. Failed chunks stay false. */
  async function contains(uris: string[]): Promise<Map<string, boolean>> {
    const saved = new Map<string, boolean>();
    for (const part of chunk(uris, LIBRARY_URI_CHUNK)) {
      try {
        const res = await call(`/me/library/contains?uris=${urisParam(part)}`);
        if (Array.isArray(res)) part.forEach((u, i) => saved.set(u, res[i] === true));
      } catch {
        // leave these unliked
      }
    }
    return saved;
  }

  async function savedAlbums(): Promise<Album[]> {
    const items = await paginate(call, '/me/albums?limit=50');
    return items.filter(i => i.album).map(i => ({ ...toAlbum(i.album), liked: true }));
  }

  async function likedSongs(): Promise<Track[]> {
    const items = await paginate(call, '/me/tracks?limit=50');
    return items.filter(i => i.track).map(i => ({ ...toTrack(i.track), liked: true }));
  }

  return {
    id: 'spotify',

    getAlbums: savedAlbums,

    async getAlbum(id: string): Promise<AlbumDetail> {
      const raw = await call(`/albums/${bareId(id)}`);
      const base = toAlbum(raw);
      const ctx: TrackContext = { album: base.title, albumId: base.id, cover: mediumImage(raw) ?? base.cover };
      const rawTracks: AnyObj[] = (raw.tracks?.items ?? []).filter(Boolean);
      if (raw.tracks?.next) {
        rawTracks.push(...(await paginate(call, raw.tracks.next)));
      }
      const tracks = rawTracks.map(t => toTrack(t, ctx));
      const saved = await contains([base.id, ...tracks.map(t => t.id)]);
      return {
        album: { ...base, liked: saved.get(base.id) ?? false },
        tracks: tracks.map(t => ({ ...t, liked: saved.get(t.id) ?? false })),
      };
    },

    async getArtists(): Promise<Artist[]> {
      const items = await paginate(call, '/me/following?type=artist&limit=50', r => r?.artists);
      return items.map(toArtist);
    },

    async getArtist(id: string): Promise<ArtistDetail> {
      const raw = bareId(id);
      const [artist, albums] = await Promise.all([
        call(`/artists/${raw}`),
        paginate(call, `/artists/${raw}/albums?include_groups=${ARTIST_ALBUM_GROUPS}&limit=50`, r => r, ARTIST_ALBUM_MAX_PAGES),
      ]);
      return {
        artist: toArtist(artist),
        albums: albums.map(a => {
          const releaseType = spotifyReleaseType(a);
          return releaseType ? { ...toAlbum(a), releaseType } : toAlbum(a);
        }),
      };
    },

    async getPlaylists(): Promise<Playlist[]> {
      const items = await paginate(call, '/me/playlists?limit=50');
      return items.map(toPlaylist);
    },

    async getPlaylist(id: string): Promise<PlaylistDetail> {
      const raw = bareId(id);
      const playlist = toPlaylist(await call(`/playlists/${raw}`));
      let entries: AnyObj[];
      try {
        entries = await paginate(call, `/playlists/${raw}/items?limit=50`);
      } catch (err) {
        if (is403(err)) return { playlist: { ...playlist, itemsHidden: true }, tracks: [] };
        throw err;
      }
      const tracks = entries
        .filter(e => !e.is_local)
        .map(e => e.item ?? e.track)
        .filter((t): t is AnyObj => t != null && t.type === 'track' && !t.is_local)
        .map(t => toTrack(t));
      return { playlist, tracks };
    },

    async getStarred(): Promise<StarredItems> {
      const [songs, albums] = await Promise.all([likedSongs(), savedAlbums()]);
      return { songs, albums };
    },

    async search(query: string): Promise<SearchResults> {
      const q = query.trim();
      if (!q) return { songs: [], albums: [], artists: [] };
      const r = await call(`/search?q=${encodeURIComponent(q)}&type=track,album,artist&limit=${SEARCH_LIMIT}`);
      const items = (x: AnyObj | undefined): AnyObj[] => (x?.items ?? []).filter(Boolean);
      return {
        songs: items(r?.tracks).filter(t => !t.is_local).map(t => toTrack(t)),
        albums: items(r?.albums).map(toAlbum),
        artists: items(r?.artists).map(toArtist),
      };
    },

    async setStarred(id: string, _kind, starred: boolean): Promise<void> {
      await call(`/me/library?uris=${encodeURIComponent(id)}`, { method: starred ? 'PUT' : 'DELETE' });
    },
  };
}
