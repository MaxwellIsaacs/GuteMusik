import { invoke } from '@tauri-apps/api/core';
import { Album, Artist, Playlist, SourceId, Track } from '../../types';
import { SearchResults } from './types';

// Typed wrappers for the Rust library commands (src-tauri/src/library). The
// Rust side owns fetching, caching, merge/dedupe and search; the webview only
// asks for ready-to-render lists.

export interface Enabled { navidrome: boolean; spotify: boolean }
export type SyncScope = 'all' | 'starred' | 'playlists';

export interface RustLibrary {
  albums: Album[];
  artists: Artist[];
  playlists: Playlist[];
  starredTracks: Track[];
  starredAlbums: Album[];
  sources: SourceId[];
  fetchedAt: Partial<Record<SourceId, number>>;
  errors: string[];
}

export const emptyLibrary = (): RustLibrary => ({
  albums: [], artists: [], playlists: [], starredTracks: [], starredAlbums: [],
  sources: [], fetchedAt: {}, errors: [],
});

export const libraryGet = (enabled: Enabled) => invoke<RustLibrary>('library_get', { enabled });
export const librarySync = (enabled: Enabled, scope: SyncScope = 'all') =>
  invoke<RustLibrary>('library_sync', { enabled, scope });
export const librarySearchLocal = (enabled: Enabled, query: string) =>
  invoke<SearchResults>('library_search_local', { enabled, query });
export const librarySearchRemote = (enabled: Enabled, query: string) =>
  invoke<SearchResults>('library_search', { enabled, query });
/** Optimistic local patch. Pass `album` when saving a Spotify album so it joins the albums list right away. */
export const librarySetLiked = (id: string, liked: boolean, album?: Album) =>
  invoke<void>('library_set_liked', album ? { id, liked, album } : { id, liked });
export const librarySubsonicConnect = (url: string, username: string, password: string) =>
  invoke<void>('library_subsonic_connect', { url, username, password });
export const librarySubsonicDisconnect = () => invoke<void>('library_subsonic_disconnect');
export const librarySpotifyForget = () => invoke<void>('library_spotify_forget');

/**
 * Which sources the UI should show. A source stays enabled while its
 * connection is still being checked so the cached snapshot appears at once;
 * it drops out only once the check says the source is gone.
 */
export function enabledSources(opts: {
  navidromeConnected: boolean;
  navidromeConnecting: boolean;
  spotifyStatus: 'checking' | 'signed-out' | 'signing-in' | 'signed-in';
}): Enabled {
  return {
    navidrome: opts.navidromeConnected || opts.navidromeConnecting,
    spotify: opts.spotifyStatus !== 'signed-out',
  };
}

export const sameEnabled = (a: Enabled, b: Enabled) => a.navidrome === b.navidrome && a.spotify === b.spotify;

// ─── Structural sharing ─────────────────────────────────────────
// IPC deserialization yields fresh objects on every library_get. Re-using the
// previous object for items whose content is unchanged keeps React.memo'd
// cards and rows from re-rendering (and keeps <img> elements from remounting)
// when a background sync lands with the same data.

const sameItem = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Returns `prev` when every item is unchanged, else a new array re-using unchanged items. */
export function shareList<T extends { id: string }>(prev: T[], next: T[]): T[] {
  if (prev === next) return prev;
  const byId = new Map<string, T>();
  for (const p of prev) byId.set(p.id, p);
  let allSame = prev.length === next.length;
  const out = next.map((n, i) => {
    const p = byId.get(n.id);
    if (p && sameItem(p, n)) {
      if (allSame && prev[i] !== p) allSame = false;
      return p;
    }
    allSame = false;
    return n;
  });
  return allSame ? prev : out;
}

export function shareLibrary(prev: RustLibrary, next: RustLibrary): RustLibrary {
  const albums = shareList(prev.albums, next.albums);
  const artists = shareList(prev.artists, next.artists);
  const playlists = shareList(prev.playlists, next.playlists);
  const starredTracks = shareList(prev.starredTracks, next.starredTracks);
  const starredAlbums = shareList(prev.starredAlbums, next.starredAlbums);
  const listsSame = albums === prev.albums && artists === prev.artists && playlists === prev.playlists
    && starredTracks === prev.starredTracks && starredAlbums === prev.starredAlbums;
  if (listsSame && sameItem(prev.sources, next.sources) && sameItem(prev.fetchedAt, next.fetchedAt) && sameItem(prev.errors, next.errors)) return prev;
  return { ...next, albums, artists, playlists, starredTracks, starredAlbums };
}
