import React, { ReactNode } from 'react';
import { ChromeIconName } from './components/ChromeIcon';

export type SourceId = 'navidrome' | 'spotify';
export interface SourceRef { source: SourceId; id: string }

/** One credited artist on a track, when the source reports them separately. */
export interface ArtistCredit { name: string; id?: string }

export interface Track {
  id: string;
  title: string;
  /** All credited artists joined for display ("Kanye West, Lil Pump"). */
  artist: string;
  /** The first credited artist. */
  artistId?: string;
  /** Per-artist credits (Spotify, OpenSubsonic). Absent on tracks from the Rust library/search. */
  artists?: ArtistCredit[];
  album: string;
  albumId?: string;
  duration: string;
  bitrate: string;
  format: string;
  liked: boolean;
  cover?: string;
  source?: SourceId;
}

export interface Album {
  id: string;
  title: string;
  artist: string;
  artistId?: string;
  year?: string;
  trackCount: number;
  format?: string;
  size: 'xl' | 'large' | 'medium' | 'small';
  cover: string;
  liked?: boolean;
  source?: SourceId;
  alternates?: SourceRef[];
  /** Release kind, when a source reports it (artist pages only). `appears_on`: the artist features on it. */
  releaseType?: ReleaseType;
}

export type ReleaseType = 'album' | 'single' | 'ep' | 'compilation' | 'appears_on';

export interface Playlist {
  id: string;
  title: string;
  cover: string;
  desc: string;
  count: number;
  source?: SourceId;
  readOnly?: boolean;
  itemsHidden?: boolean;
  /** A GuteMusik (local, mixed-source) playlist: `local:` id, no single source. */
  local?: boolean;
  /** Up to four track covers for a mosaic (local playlists). */
  covers?: string[];
}

export interface Artist {
    id: string;
    name: string;
    genre: string;
    albumCount: number;
    cover: string;
    desc: string;
    source?: SourceId;
    alternates?: SourceRef[];
}

export interface NavItem {
  id: string;
  label: string;
  icon: ReactNode;
}

export interface ContextMenuState {
  x: number;
  y: number;
  type: string;
  item: any;
}

export type ViewState = 'Discover' | 'Library' | 'Playlists' | 'Queue' | 'Artist' | 'Album' | 'Settings' | `Plugin:${string}`;

export interface ServerState {
  isConnected: boolean;
  isConnecting: boolean;
  error: string | null;
  serverUrl: string | null;
}

/** @deprecated Use usePluginAPI() hook instead. Kept for backward compatibility with external plugins. */
export interface PluginViewProps {
  onPlayTrack: (track: Track, queue?: Track[]) => void;
  onNavigateToAlbum: (id: string) => void;
  onNavigateToArtist: (id: string) => void;
  onContextMenu: (e: React.MouseEvent, item: any, type: string) => void;
  onToast: (msg: string) => void;
  serverState: ServerState;
  refreshAlbums: () => Promise<void>;
  refreshArtists: () => Promise<void>;
}

// ─── Plugin Host API ──────────────────────────────────────────
// The plugin contract. PLUGINS.md is the guide; plugin-sdk/index.ts re-exports
// these types for plugin code (`import type { ... } from '@gutemusik/sdk'`).
// Every member here is reachable from `usePluginAPI()`. A member whose
// permission the plugin lacks is replaced by a harmless no-op (see PluginPermission).

/** Playback. Permission: `audio`. */
export interface PluginAudioAPI {
  /**
   * Current playback. Re-renders a plugin *view* on every change, including
   * the 4 Hz `currentTime`/`duration` ticks. In a `service` or `settings`
   * panel the ticks are not subscribed (they read 0): call `getProgress()`.
   */
  state: {
    currentTrack: Track | null;
    isPlaying: boolean;
    /** Seconds. */
    currentTime: number;
    /** Seconds. */
    duration: number;
    /** 0..1 */
    volume: number;
    isMuted: boolean;
    isLoading: boolean;
    error: string | null;
  };
  /** Latest position without subscribing to ticks. Safe in services and event handlers. */
  getProgress: () => { currentTime: number; duration: number };
  /** Play `track`; `queue` (which should contain `track`) replaces the play queue. */
  playTrack: (track: Track, queue?: Track[]) => void;
  pause: () => void;
  resume: () => void;
  togglePlay: () => void;
  next: () => void;
  previous: () => void;
  /** Seconds. */
  seek: (time: number) => void;
  /** 0..100 */
  seekPercent: (percent: number) => void;
  /** 0..1 */
  setVolume: (volume: number) => void;
  toggleMute: () => void;
  isShuffled: boolean;
  repeatMode: 'off' | 'all' | 'one';
  toggleShuffle: () => void;
  cycleRepeat: () => void;
}

/** The merged Navidrome + Spotify library. Permission: `library`. */
export interface PluginLibraryAPI {
  serverState: ServerState;
  albums: Album[];
  artists: Artist[];
  playlists: Playlist[];
  starredTracks: Track[];
  starredAlbums: Album[];
  queueTracks: Track[];
  refreshAlbums: () => Promise<void>;
  refreshArtists: () => Promise<void>;
  refreshPlaylists: () => Promise<void>;
  refreshAll: () => Promise<void>;
  refreshStarred: () => Promise<void>;
  /** Appends to the end of the play queue. */
  addToQueue: (track: Track) => void;
  /** Like/unlike. Resolves to the new starred state. */
  toggleStar: (id: string, type: 'song' | 'album', currentlyStarred: boolean) => Promise<boolean>;
  /** Runs the app-wide search; results land in `searchResults` (shared with the search bar). */
  search: (query: string) => Promise<void>;
  clearSearch: () => void;
  searchQuery: string;
  searchResults: { songs: Track[]; albums: Album[]; artists: Artist[] };
  isSearching: boolean;
}

/** Moving around the app. Permission: `nav`. */
export interface PluginNavAPI {
  navigateToAlbum: (id: string) => void;
  navigateToArtist: (id: string) => void;
  /** Opens another plugin's page (e.g. Stats → Scrobbler settings). */
  navigateToPlugin: (id: string) => void;
}

/** App chrome. Permission: `ui`. */
export interface PluginUIAPI {
  /** A short message at the bottom of the window. */
  toast: (msg: string) => void;
  /** The app's context menu for `item` (a Track, Album, Artist or Playlist). `type`: 'track' | 'album' | 'artist' | 'playlist'. */
  contextMenu: (e: React.MouseEvent, item: any, type: string) => void;
}

/**
 * Per-plugin key/value store (localStorage, JSON-serialised, keys are scoped to
 * the plugin id). Always granted. Not for secrets. Synchronous.
 */
export interface PluginStorageAPI {
  /** The stored value, or null when absent or unreadable. */
  get: <T = unknown>(key: string) => T | null;
  set: (key: string, value: unknown) => void;
  remove: (key: string) => void;
}

/**
 * Raw Tauri IPC to the Rust backend. Permission: `ipc`. Only commands
 * registered in src-tauri/src/lib.rs exist (downloader_* need the `plugins` Cargo feature).
 */
export interface PluginIpcAPI {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  /** Resolves to an unsubscribe function: call it on unmount. */
  listen: <T = unknown>(event: string, handler: (payload: T) => void) => Promise<() => void>;
}

/** What `usePluginAPI()` returns. */
export interface PluginHostAPI {
  pluginId: string;
  audio: PluginAudioAPI;
  library: PluginLibraryAPI;
  nav: PluginNavAPI;
  ui: PluginUIAPI;
  storage: PluginStorageAPI;
  ipc: PluginIpcAPI;
}

/**
 * Capabilities an imported plugin asks for (manifest.json `permissions`, or the
 * definition's). Omit the list and the plugin gets all of them. Built-in plugins
 * always get all. Not a sandbox: imported code runs in the app's page.
 */
export type PluginPermission = 'audio' | 'library' | 'nav' | 'ui' | 'storage' | 'ipc';

/** manifest.json inside a plugin folder or .gutemusik zip. */
export interface PluginManifest {
  /** Lowercase, digits and dashes. Must equal the id passed to registerPlugin. */
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  /** Informational; the sidebar icon comes from the definition's `icon`. */
  icon?: string;
  /** Used when the definition passed to registerPlugin has no `permissions`. */
  permissions?: PluginPermission[];
}

/** A plugin. Built-ins export one from plugins/<id>/index.tsx; imported plugins pass one to registerPlugin. */
export interface PluginDefinition {
  /** Unique, stable: storage keys and the `Plugin:<id>` route derive from it. */
  id: string;
  /** Sidebar label. */
  label: string;
  /** A ChromeIcon name (e.g. 'music-note') or a component taking { size, className }. */
  icon: ChromeIconName | React.FC<{ size: number; className?: string }>;
  /** The plugin's page, opened from the sidebar. Can call usePluginAPI(). */
  view: React.FC;
  /** Panel shown under the plugin's row in Settings → Plugins while enabled. Can call usePluginAPI() (no progress ticks). */
  settings?: React.FC;
  /**
   * Headless component mounted for the app's lifetime while the plugin is
   * enabled, for background work (scrobbling, keeping a radio queue topped up).
   * Can call usePluginAPI() (no progress ticks; use audio.getProgress()). Must
   * render null and stay cheap. A crash unmounts it, logged, without taking the app down.
   */
  service?: React.FC;
  permissions?: PluginPermission[];
  /** @deprecated Never called by the host. Use `service` (a useEffect with cleanup) instead. */
  init?: (api: PluginHostAPI) => void | (() => void);
  /** @deprecated Never called by the host. Use `service` instead. */
  cleanup?: () => void;
}
