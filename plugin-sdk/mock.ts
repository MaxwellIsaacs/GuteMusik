// A complete, inert PluginHostAPI for tests and for the build's smoke render.
// No imports beyond types: scripts/plugin.mjs bundles this file on its own.

import type { PluginHostAPI, PluginAudioAPI, PluginLibraryAPI, PluginNavAPI, PluginUIAPI, PluginStorageAPI, PluginIpcAPI } from '../types';

export interface MockPluginAPIOverrides {
  pluginId?: string;
  audio?: Partial<Omit<PluginAudioAPI, 'state'>> & { state?: Partial<PluginAudioAPI['state']> };
  library?: Partial<PluginLibraryAPI>;
  nav?: Partial<PluginNavAPI>;
  ui?: Partial<PluginUIAPI>;
  storage?: Partial<PluginStorageAPI>;
  ipc?: Partial<PluginIpcAPI>;
}

const noop = () => {};
const noopAsync = () => Promise.resolve();

/** In-memory storage with the real JSON semantics. */
export function createMemoryStorage(): PluginStorageAPI {
  const m = new Map<string, string>();
  return {
    get: <T = unknown>(key: string): T | null => (m.has(key) ? JSON.parse(m.get(key)!) : null),
    set: (key, value) => { m.set(key, JSON.stringify(value)); },
    remove: (key) => { m.delete(key); },
  };
}

/**
 * Nothing playing, an empty library, no-op actions, in-memory storage, IPC that
 * rejects. Override any part: `createMockPluginAPI({ audio: { state: { currentTrack } } })`.
 */
export function createMockPluginAPI(o: MockPluginAPIOverrides = {}): PluginHostAPI {
  const audio: PluginAudioAPI = {
    getProgress: () => ({ currentTime: 0, duration: 0 }),
    playTrack: noop, pause: noop, resume: noop, togglePlay: noop, next: noop, previous: noop,
    seek: noop, seekPercent: noop, setVolume: noop, toggleMute: noop,
    isShuffled: false, repeatMode: 'off', toggleShuffle: noop, cycleRepeat: noop,
    ...o.audio,
    state: { currentTrack: null, isPlaying: false, currentTime: 0, duration: 0, volume: 1, isMuted: false, isLoading: false, error: null, ...o.audio?.state },
  };
  const library: PluginLibraryAPI = {
    serverState: { isConnected: false, isConnecting: false, error: null, serverUrl: null },
    albums: [], artists: [], playlists: [], starredTracks: [], starredAlbums: [], queueTracks: [],
    refreshAlbums: noopAsync, refreshArtists: noopAsync, refreshPlaylists: noopAsync, refreshAll: noopAsync, refreshStarred: noopAsync,
    addToQueue: noop, toggleStar: () => Promise.resolve(false),
    search: noopAsync, clearSearch: noop, searchQuery: '', searchResults: { songs: [], albums: [], artists: [] }, isSearching: false,
    ...o.library,
  };
  return {
    pluginId: o.pluginId ?? 'mock-plugin',
    audio,
    library,
    nav: { navigateToAlbum: noop, navigateToArtist: noop, navigateToPlugin: noop, ...o.nav },
    ui: { toast: noop, contextMenu: noop, ...o.ui },
    storage: { ...createMemoryStorage(), ...o.storage },
    ipc: {
      invoke: (cmd: string) => Promise.reject(new Error(`mock ipc: ${cmd}`)),
      listen: () => Promise.resolve(noop),
      ...o.ipc,
    },
  };
}
