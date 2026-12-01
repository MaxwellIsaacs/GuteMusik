import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { Album, Artist, Playlist, Track } from '../types';
import { useServer } from './ServerContext';
import { AlbumDetail, ArtistDetail, LibrarySource, PlaylistDetail, SearchResults, StarKind } from '../services/library/types';
import { sourceOfId } from '../services/library/ids';
import { createSubsonicSource } from '../services/library/subsonicSource';
import { createSpotifySource } from '../services/library/spotifySource';
import { tauriSpotifyCall } from '../services/library/spotifyCall';
import { emptySearchResults, getArtistDetail, routeSource, Sources } from '../services/library/library';
import {
  Enabled, RustLibrary, SyncScope, emptyLibrary, enabledSources, libraryGet, librarySearchLocal,
  librarySearchRemote, librarySetLiked, librarySpotifyForget, librarySync, sameEnabled, shareLibrary,
} from '../services/library/rustLibrary';
import { arrangeSearch } from '../services/library/searchArrange';
import { perfMark } from '../utils/perf';

export type SpotifyStatus = 'checking' | 'signed-out' | 'signing-in' | 'signed-in';
export interface SpotifyAccount { status: SpotifyStatus; user: string | null; needsRelogin: boolean; clientIdSet: boolean; error: string | null }
export interface LibraryContextType {
  hasNavidrome: boolean;            // useServer().state.isConnected
  hasSpotify: boolean;              // spotify.status === 'signed-in'
  hasAnySource: boolean;            // hasNavidrome || hasSpotify
  spotify: SpotifyAccount;
  spotifyLogin(): Promise<void>;    // invoke('spotify_login'), then reload Spotify data
  spotifyLogout(): Promise<void>;   // invoke('spotify_logout'), clear Spotify data
  spotifySetClientId(id: string): Promise<void>; // save the user's Spotify app client ID; throws on a malformed one

  albums: Album[]; artists: Artist[]; playlists: Playlist[];   // merged (in Rust)
  starredTracks: Track[]; starredAlbums: Album[];             // merged (in Rust)
  isLoadingAlbums: boolean; isLoadingArtists: boolean;
  isLoadingPlaylists: boolean; isLoadingStarred: boolean;
  refreshAll(): Promise<void>;      // both sources
  refreshStarred(): Promise<void>;
  refreshPlaylists(): Promise<void>;

  getAlbum(id: string): Promise<AlbumDetail>;       // routed by id prefix
  getArtist(id: string): Promise<ArtistDetail>;     // routed; merges Spotify alternate's albums
  getPlaylist(id: string): Promise<PlaylistDetail>; // routed

  searchQuery: string; searchResults: SearchResults; isSearching: boolean;
  searchLocal(query: string): Promise<void>; // instant, over the cached library only
  search(query: string): Promise<void>;      // local first, then remote on both sources, merged
  clearSearch(): void;

  toggleStar(id: string, kind: StarKind, currentlyStarred: boolean): Promise<boolean>; // routed; true on success
  /** Save/unsave a Spotify album in the user's Spotify library. Optimistic; reverts and throws on failure. */
  setAlbumSaved(album: Album, saved: boolean): Promise<void>;
  isReadOnlyPlaylist(id: string): boolean;          // true for spotify: ids
}

interface SpotifyStatusResponse { logged_in: boolean; user: string | null; needs_relogin?: boolean; client_id_set?: boolean }

const LibraryContext = createContext<LibraryContextType | null>(null);

const accountFrom = (r: SpotifyStatusResponse): SpotifyAccount => ({
  status: r.logged_in ? 'signed-in' : 'signed-out',
  user: r.user ?? null,
  needsRelogin: r.needs_relogin ?? false,
  clientIdSet: r.client_id_set ?? false,
  error: null,
});

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function LibraryProvider({ children }: { children: ReactNode }) {
  const server = useServer();
  const hasNavidrome = server.state.isConnected;

  // ─── Spotify account ────────────────────────────────────────
  const [spotify, setSpotify] = useState<SpotifyAccount>({ status: 'checking', user: null, needsRelogin: false, clientIdSet: false, error: null });
  const hasSpotify = spotify.status === 'signed-in';
  const hasAnySource = hasNavidrome || hasSpotify;

  useEffect(() => {
    let cancelled = false;
    const t0 = performance.now();
    invoke<SpotifyStatusResponse>('spotify_status')
      .then(r => { perfMark('spotify_status', t0); if (!cancelled) setSpotify(accountFrom(r)); })
      .catch(() => { if (!cancelled) setSpotify(s => ({ ...s, status: 'signed-out', user: null, needsRelogin: false, error: null })); });
    return () => { cancelled = true; };
  }, []);

  // Open the librespot session early so the first click plays without the connect handshake.
  useEffect(() => {
    if (hasSpotify) invoke('spotify_warm_up').catch(() => {});
  }, [hasSpotify]);

  // ─── Detail sources (single-item fetches stay in TS) ────────
  const navidromeSource = useMemo<LibrarySource | null>(
    () => (hasNavidrome && server.api ? createSubsonicSource(server.api) : null),
    [hasNavidrome, server.api],
  );
  const spotifySourceRef = useRef<LibrarySource>(createSpotifySource(tauriSpotifyCall));
  const spotifySource = hasSpotify ? spotifySourceRef.current : null;

  const sources = useMemo<Sources>(() => {
    const s: Sources = {};
    if (navidromeSource) s.navidrome = navidromeSource;
    if (spotifySource) s.spotify = spotifySource;
    return s;
  }, [navidromeSource, spotifySource]);

  // ─── Library lists (owned by Rust) ──────────────────────────
  // Keyed on the resulting booleans, not the inputs: connecting -> connected
  // must not produce a new object (it used to trigger a second library_get and
  // a full re-render with fresh identities).
  const enabledNow = enabledSources({
    navidromeConnected: hasNavidrome,
    navidromeConnecting: server.state.isConnecting,
    spotifyStatus: spotify.status,
  });
  const enabled = useMemo<Enabled>(() => enabledNow, [enabledNow.navidrome, enabledNow.spotify]); // eslint-disable-line react-hooks/exhaustive-deps
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const [lib, setLib] = useState<RustLibrary>(emptyLibrary);
  const [syncing, setSyncing] = useState<{ navidrome: boolean; spotify: boolean }>({ navidrome: false, spotify: false });
  const getSeq = useRef(0);

  const reload = useCallback(async (why: string) => {
    const seq = ++getSeq.current;
    const e = enabledRef.current;
    const t0 = performance.now();
    try {
      const r = await libraryGet(e);
      perfMark(`library_get (${why})`, t0, `${r.albums.length} albums, ${r.starredTracks.length} tracks`);
      // Structural sharing: unchanged items (and unchanged lists) keep their
      // previous identity so memoized cards/rows don't re-render or remount.
      if (seq === getSeq.current && sameEnabled(e, enabledRef.current)) setLib(prev => shareLibrary(prev, r));
    } catch (err) {
      console.error('library_get failed:', err);
    }
  }, []);

  // Cached snapshot appears immediately; re-read whenever the enabled set changes.
  useEffect(() => { reload('enabled'); }, [enabled, reload]);

  // A sync (ours or a playlist edit from ServerContext) landed: re-read the merged view.
  useEffect(() => {
    const un: Promise<UnlistenFn> = listen('library:updated', () => { reload('updated'); });
    return () => { un.then(f => f()); };
  }, [reload]);

  const sync = useCallback(async (which: Partial<Enabled>, scope: SyncScope = 'all') => {
    const e: Enabled = { navidrome: !!which.navidrome, spotify: !!which.spotify };
    if (!e.navidrome && !e.spotify) return;
    setSyncing(s => ({ navidrome: s.navidrome || e.navidrome, spotify: s.spotify || e.spotify }));
    const t0 = performance.now();
    try {
      const r = await librarySync(e, scope);
      perfMark(`library_sync ${scope} ${e.navidrome ? 'nd ' : ''}${e.spotify ? 'sp' : ''}`, t0);
      for (const err of r.errors) console.error('Library sync:', err);
    } catch (err) {
      console.error('library_sync failed:', err);
    } finally {
      setSyncing(s => ({ navidrome: s.navidrome && !e.navidrome, spotify: s.spotify && !e.spotify }));
    }
  }, []);

  // Stale-while-revalidate: once a source is really connected, refresh it in the background.
  useEffect(() => { if (hasNavidrome) sync({ navidrome: true }); }, [hasNavidrome, sync]);
  useEffect(() => { if (hasSpotify) sync({ spotify: true }); }, [hasSpotify, sync]);

  const spotifyLogin = useCallback(async () => {
    // A Reconnect (already signed in, new scopes needed) keeps 'signed-in' so the
    // Spotify library stays on screen while the browser consent runs.
    const reconnecting = hasSpotify;
    if (!reconnecting) setSpotify(s => ({ ...s, status: 'signing-in', error: null }));
    else setSpotify(s => ({ ...s, error: null }));
    try {
      const r = await invoke<SpotifyStatusResponse>('spotify_login');
      setSpotify(accountFrom(r));
      // The hasSpotify effect syncs on a fresh sign-in; sync explicitly on a reconnect.
      if (r.logged_in && reconnecting) await sync({ spotify: true });
    } catch (e) {
      if (reconnecting) setSpotify(s => ({ ...s, error: errorText(e) }));
      else setSpotify(s => ({ ...s, status: 'signed-out', user: null, needsRelogin: false, error: errorText(e) }));
    }
  }, [hasSpotify, sync]);

  const spotifyLogout = useCallback(async () => {
    try {
      await invoke('spotify_logout');
      setSpotify(s => ({ ...s, status: 'signed-out', user: null, needsRelogin: false, error: null }));
    } catch (e) {
      setSpotify(s => ({ ...s, error: errorText(e) }));
    } finally {
      await librarySpotifyForget().catch(() => {});
      reload('logout');
    }
  }, [reload]);

  // A different client ID signs the Web API out (its refresh token belongs to
  // the old app), so the account drops to signed-out until Connect runs again.
  const spotifySetClientId = useCallback(async (id: string) => {
    await invoke('spotify_set_client_id', { id });
    setSpotify(accountFrom(await invoke<SpotifyStatusResponse>('spotify_status')));
  }, []);

  const refreshAll = useCallback(() => sync({ navidrome: hasNavidrome, spotify: hasSpotify }), [hasNavidrome, hasSpotify, sync]);
  const refreshStarred = useCallback(() => sync({ navidrome: hasNavidrome, spotify: hasSpotify }, 'starred'), [hasNavidrome, hasSpotify, sync]);
  const refreshPlaylists = useCallback(() => sync({ navidrome: hasNavidrome, spotify: hasSpotify }, 'playlists'), [hasNavidrome, hasSpotify, sync]);

  // ─── Detail getters ─────────────────────────────────────────
  const getAlbum = useCallback(async (id: string) => routeSource(id, sources).getAlbum(id), [sources]);
  // Artists merged across sources by search, by id. Navigating clears the search,
  // so the artist page reads the merged entry (and its alternates) from here.
  const searchArtistsRef = useRef(new Map<string, Artist>());
  const getArtist = useCallback(async (id: string) => {
    const fromSearch = searchArtistsRef.current.get(id);
    const known = fromSearch?.alternates?.length ? [fromSearch, ...lib.artists] : lib.artists;
    return getArtistDetail(id, sources, known);
  }, [sources, lib.artists]);
  const getPlaylist = useCallback(async (id: string) => routeSource(id, sources).getPlaylist(id), [sources]);

  // ─── Search ─────────────────────────────────────────────────
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResults>(emptySearchResults);
  const [isSearching, setIsSearching] = useState(false);
  const searchSeq = useRef(0);
  const showResults = useCallback((r: SearchResults) => {
    const arranged = arrangeSearch(r, enabledRef.current.navidrome);
    for (const a of arranged.artists) if (a.alternates?.length) searchArtistsRef.current.set(a.id, a);
    setSearchResults(arranged);
  }, []);

  const searchLocal = useCallback(async (query: string) => {
    const seq = ++searchSeq.current;
    setSearchQuery(query);
    if (!query.trim()) {
      setSearchResults(emptySearchResults());
      setIsSearching(false);
      return;
    }
    const t0 = performance.now();
    try {
      const r = await librarySearchLocal(enabledRef.current, query);
      perfMark('search local', t0, `${r.songs.length}/${r.albums.length}/${r.artists.length}`);
      if (seq === searchSeq.current) showResults(r);
    } catch (e) {
      console.error('Local search failed:', e);
    }
  }, [showResults]);

  const search = useCallback(async (query: string) => {
    await searchLocal(query);
    const seq = searchSeq.current;
    if (!query.trim()) return;
    setIsSearching(true);
    const t0 = performance.now();
    try {
      const r = await librarySearchRemote(enabledRef.current, query);
      perfMark('search remote', t0, `${r.songs.length}/${r.albums.length}/${r.artists.length}`);
      if (seq === searchSeq.current) showResults(r);
    } catch (e) {
      console.error('Search failed:', e);
    } finally {
      if (seq === searchSeq.current) setIsSearching(false);
    }
  }, [searchLocal, showResults]);

  const clearSearch = useCallback(() => {
    searchSeq.current += 1;
    setSearchQuery('');
    setSearchResults(emptySearchResults());
    setIsSearching(false);
  }, []);

  // ─── Stars ──────────────────────────────────────────────────
  const toggleStar = useCallback(async (id: string, kind: StarKind, currentlyStarred: boolean): Promise<boolean> => {
    if (sourceOfId(id) === 'navidrome') {
      return server.toggleStar(id, kind, currentlyStarred);
    }
    if (!hasSpotify) return false;
    try {
      await spotifySourceRef.current.setStarred(id, kind, !currentlyStarred);
      // Optimistic local patch, then the real starred list in the background.
      await librarySetLiked(id, !currentlyStarred).catch(() => {});
      await reload('liked');
      sync({ spotify: true }, 'starred');
      return true;
    } catch (e) {
      console.error('Failed to toggle Spotify star:', e);
      return false;
    }
  }, [server.toggleStar, hasSpotify, reload, sync]);

  const setAlbumSaved = useCallback(async (album: Album, saved: boolean): Promise<void> => {
    if (sourceOfId(album.id) !== 'spotify') throw new Error('Not a Spotify album');
    if (!hasSpotify) throw new Error('Spotify is not signed in');
    // Optimistic: the album joins (or leaves) the merged Albums list before the request.
    await librarySetLiked(album.id, saved, saved ? album : undefined).catch(() => {});
    await reload('album save');
    try {
      await spotifySourceRef.current.setStarred(album.id, 'album', saved);
    } catch (e) {
      await librarySetLiked(album.id, !saved, !saved ? album : undefined).catch(() => {});
      await reload('album save revert');
      throw e;
    }
    // Confirm against Spotify in the background (/me/albums is the saved list).
    sync({ spotify: true }, 'starred');
  }, [hasSpotify, reload, sync]);

  const isReadOnlyPlaylist = useCallback((id: string) => sourceOfId(id) === 'spotify', []);

  // Loading = a sync is running and we have nothing cached to show meanwhile.
  const anySyncing = syncing.navidrome || syncing.spotify;
  const value = useMemo<LibraryContextType>(() => ({
    hasNavidrome, hasSpotify, hasAnySource,
    spotify, spotifyLogin, spotifyLogout, spotifySetClientId,
    albums: lib.albums, artists: lib.artists, playlists: lib.playlists,
    starredTracks: lib.starredTracks, starredAlbums: lib.starredAlbums,
    isLoadingAlbums: anySyncing && lib.albums.length === 0,
    isLoadingArtists: anySyncing && lib.artists.length === 0,
    isLoadingPlaylists: anySyncing && lib.playlists.length === 0,
    isLoadingStarred: anySyncing && lib.starredTracks.length === 0 && lib.starredAlbums.length === 0,
    refreshAll, refreshStarred, refreshPlaylists,
    getAlbum, getArtist, getPlaylist,
    searchQuery, searchResults, isSearching, searchLocal, search, clearSearch,
    toggleStar, setAlbumSaved, isReadOnlyPlaylist,
  }), [
    hasNavidrome, hasSpotify, hasAnySource,
    spotify, spotifyLogin, spotifyLogout, spotifySetClientId,
    lib, anySyncing,
    refreshAll, refreshStarred, refreshPlaylists,
    getAlbum, getArtist, getPlaylist,
    searchQuery, searchResults, isSearching, searchLocal, search, clearSearch,
    toggleStar, setAlbumSaved, isReadOnlyPlaylist,
  ]);

  return <LibraryContext.Provider value={value}>{children}</LibraryContext.Provider>;
}

export function useLibrary(): LibraryContextType {
  const ctx = useContext(LibraryContext);
  if (!ctx) throw new Error('useLibrary must be used within a LibraryProvider');
  return ctx;
}
