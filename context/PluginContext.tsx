import React, { createContext, useContext, useMemo, ReactNode } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen as tauriListen } from '@tauri-apps/api/event';
import { useAudio, useAudioProgress, useAudioProgressRef, AudioProgress } from './AudioContext';
import { useServer } from './ServerContext';
import { useLibrary } from './LibraryContext';
import { PluginDefinition, PluginHostAPI, PluginStorageAPI, PluginIpcAPI, PluginPermission, PluginViewProps } from '../types';
import { createPluginStorage } from '../services/pluginStorage';

/** App-level callbacks every plugin scope needs. App provides them once, at the root. */
export interface PluginHostCallbacks {
  navigateToAlbum: (id: string) => void;
  navigateToArtist: (id: string) => void;
  navigateToPlugin: (id: string) => void;
  toast: (msg: string) => void;
  contextMenu: (e: React.MouseEvent, item: any, type: string) => void;
  /** Built-in plugins skip the permission check. */
  isBuiltin: (pluginId: string) => boolean;
}

const noop = () => {};
function noopAsync() { return Promise.resolve(); }
const DENIED_MSG = 'Permission denied';

const HostCallbacksContext = createContext<PluginHostCallbacks>({
  navigateToAlbum: noop, navigateToArtist: noop, navigateToPlugin: noop, toast: noop, contextMenu: noop, isBuiltin: () => false,
});

export const PluginHostCallbacksProvider = HostCallbacksContext.Provider;

interface PluginProviderProps extends Partial<Omit<PluginHostCallbacks, 'isBuiltin'>> {
  pluginId: string;
  permissions?: PluginPermission[];
  isBuiltin?: boolean;
  /**
   * Subscribe to the 4 Hz progress ticks (`audio.state.currentTime/duration`).
   * True for plugin views; false for services and settings panels, which read
   * `audio.getProgress()` instead and so do not re-render four times a second.
   */
  live?: boolean;
  children: ReactNode;
}

const PluginContext = createContext<PluginHostAPI | null>(null);

/** Raw provider: lets tests hand a view any PluginHostAPI (see createMockPluginAPI). */
export const PluginAPIProvider = PluginContext.Provider;

const ZERO_PROGRESS: AudioProgress = { currentTime: 0, duration: 0 };

/** Provides `usePluginAPI()` to its children. Omitted callbacks come from PluginHostCallbacksProvider. */
export function PluginProvider({ live = true, ...props }: PluginProviderProps) {
  return live ? <LiveProvider {...props} /> : <Provider {...props} progress={ZERO_PROGRESS} />;
}

function LiveProvider(props: Omit<PluginProviderProps, 'live'>) {
  const progress = useAudioProgress();
  return <Provider {...props} progress={progress} />;
}

function Provider({
  pluginId,
  permissions,
  isBuiltin,
  progress,
  children,
  ...overrides
}: Omit<PluginProviderProps, 'live'> & { progress: AudioProgress }) {
  const host = useContext(HostCallbacksContext);
  const navigateToAlbum = overrides.navigateToAlbum ?? host.navigateToAlbum;
  const navigateToArtist = overrides.navigateToArtist ?? host.navigateToArtist;
  const navigateToPlugin = overrides.navigateToPlugin ?? host.navigateToPlugin;
  const toast = overrides.toast ?? host.toast;
  const contextMenu = overrides.contextMenu ?? host.contextMenu;
  const builtin = isBuiltin ?? host.isBuiltin(pluginId);

  const hasPermission = (perm: PluginPermission) =>
    builtin || !permissions || permissions.includes(perm);
  const audio = useAudio();
  const progressRef = useAudioProgressRef();
  const server = useServer();
  const library = useLibrary();

  const storage: PluginStorageAPI = useMemo(() => createPluginStorage(pluginId), [pluginId]);

  const ipc: PluginIpcAPI = useMemo(() => {
    if (!hasPermission('ipc')) {
      return {
        invoke: () => Promise.reject(new Error(DENIED_MSG)),
        listen: () => Promise.resolve(() => {}),
      };
    }
    return {
      invoke: <T = unknown,>(cmd: string, args?: Record<string, unknown>) =>
        invoke<T>(cmd, args),
      listen: async <T = unknown,>(event: string, handler: (payload: T) => void) => {
        const unlisten = await tauriListen<T>(event, (e) => handler(e.payload));
        return unlisten;
      },
    };
  }, [builtin, permissions]);

  const emptyState = { currentTrack: null, isPlaying: false, currentTime: 0, duration: 0, volume: 0, isMuted: false, isLoading: false, error: null };
  const emptyLibrary = { serverState: { isConnected: false, isConnecting: false, error: null, serverUrl: null }, albums: [], artists: [], playlists: [], starredTracks: [], starredAlbums: [], queueTracks: [], refreshAlbums: noopAsync, refreshArtists: noopAsync, refreshPlaylists: noopAsync, refreshAll: noopAsync, refreshStarred: noopAsync, addToQueue: noop, toggleStar: () => Promise.resolve(false), search: noopAsync, clearSearch: noop, searchQuery: '', searchResults: { songs: [], albums: [], artists: [] }, isSearching: false };

  const api: PluginHostAPI = useMemo(() => ({
    pluginId,
    audio: hasPermission('audio') ? {
      // Plugin contract keeps currentTime/duration in `state`; only live
      // (view) scopes subscribe to the 4 Hz ticks.
      state: { ...audio.state, currentTime: progress.currentTime, duration: progress.duration },
      getProgress: () => ({ currentTime: progressRef.current.currentTime, duration: progressRef.current.duration }),
      playTrack: audio.playTrack,
      pause: audio.pause,
      resume: audio.resume,
      togglePlay: audio.togglePlay,
      next: audio.next,
      previous: audio.previous,
      seek: audio.seek,
      seekPercent: audio.seekPercent,
      setVolume: audio.setVolume,
      toggleMute: audio.toggleMute,
      isShuffled: audio.isShuffled,
      repeatMode: audio.repeatMode,
      toggleShuffle: audio.toggleShuffle,
      cycleRepeat: audio.cycleRepeat,
    } : { state: emptyState, getProgress: () => ({ currentTime: 0, duration: 0 }), playTrack: noop, pause: noop, resume: noop, togglePlay: noop, next: noop, previous: noop, seek: noop, seekPercent: noop, setVolume: noop, toggleMute: noop, isShuffled: false, repeatMode: 'off' as const, toggleShuffle: noop, cycleRepeat: noop },
    library: hasPermission('library') ? {
      serverState: server.state,
      albums: library.albums,
      artists: library.artists,
      playlists: library.playlists,
      starredTracks: library.starredTracks,
      starredAlbums: library.starredAlbums,
      queueTracks: server.queueTracks,
      refreshAlbums: library.refreshAll,
      refreshArtists: library.refreshAll,
      refreshPlaylists: library.refreshPlaylists,
      refreshAll: library.refreshAll,
      refreshStarred: library.refreshStarred,
      addToQueue: server.addToQueue,
      toggleStar: library.toggleStar,
      search: library.search,
      clearSearch: library.clearSearch,
      searchQuery: library.searchQuery,
      searchResults: library.searchResults,
      isSearching: library.isSearching,
    } : emptyLibrary,
    nav: hasPermission('nav') ? { navigateToAlbum, navigateToArtist, navigateToPlugin } : { navigateToAlbum: noop, navigateToArtist: noop, navigateToPlugin: noop },
    ui: hasPermission('ui') ? { toast, contextMenu } : { toast: noop, contextMenu: noop },
    storage,
    ipc,
  }), [
    pluginId, audio, progress, progressRef, server, library,
    navigateToAlbum, navigateToArtist, navigateToPlugin, toast, contextMenu,
    storage, ipc, builtin, permissions,
  ]);

  return (
    <PluginContext.Provider value={api}>
      {children}
    </PluginContext.Provider>
  );
}

export function usePluginAPI(): PluginHostAPI {
  const ctx = useContext(PluginContext);
  if (!ctx) {
    throw new Error('usePluginAPI must be used within a <PluginProvider> (plugin view, settings or service)');
  }
  return ctx;
}

/**
 * Renders a plugin view with the deprecated PluginViewProps too, so imported
 * plugins written against the old props API (importable-plugins/downloader)
 * keep working. Built-in views ignore the props.
 */
export const PluginViewHost: React.FC<{ view: PluginDefinition['view'] }> = ({ view }) => {
  const api = usePluginAPI();
  const View = view as React.FC<Partial<PluginViewProps>>;
  const legacy: PluginViewProps = {
    onPlayTrack: api.audio.playTrack,
    onNavigateToAlbum: api.nav.navigateToAlbum,
    onNavigateToArtist: api.nav.navigateToArtist,
    onContextMenu: api.ui.contextMenu,
    onToast: api.ui.toast,
    serverState: api.library.serverState,
    refreshAlbums: api.library.refreshAlbums,
    refreshArtists: api.library.refreshArtists,
  };
  return <View {...legacy} />;
};
