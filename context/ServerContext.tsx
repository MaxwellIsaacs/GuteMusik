import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, ReactNode } from 'react';
import { SubsonicAPI, ServerConfig } from '../services/subsonic';
import { Track, Playlist } from '../types';
import { saveCredentials, loadCredentials, clearCredentials } from '../services/credentialStore';
import {
  librarySetLiked, librarySubsonicConnect, librarySubsonicDisconnect, librarySync,
} from '../services/library/rustLibrary';
import { perfMark } from '../utils/perf';

// Connection + Navidrome write operations (playlists, stars) + the play queue.
// Library lists live in Rust and are read through LibraryContext.

interface ServerState {
  isConnected: boolean;
  isConnecting: boolean;
  error: string | null;
  serverUrl: string | null;
}

interface ServerContextType {
  /** Saved credentials are still being read at startup (no connect started yet). */
  isRestoring: boolean;
  // Connection state
  state: ServerState;
  api: SubsonicAPI | null;

  // Actions
  connect: (config: ServerConfig) => Promise<boolean>;
  disconnect: () => void;

  // Queue management
  queueTracks: Track[];
  setQueueTracks: React.Dispatch<React.SetStateAction<Track[]>>;
  addToQueue: (track: Track) => void;

  // Playlist management (Navidrome only; the Rust library re-syncs playlists after each).
  // All reject when Navidrome isn't connected or the server refuses.
  updatePlaylistInfo: (id: string, name?: string, description?: string) => Promise<void>;
  createPlaylist: (name: string, description?: string) => Promise<Playlist>;
  /** Creates (or, given `playlistId`, overwrites) a Navidrome playlist holding exactly `songIds`. */
  savePlaylistSongs: (name: string, songIds: string[], playlistId?: string) => Promise<Playlist>;
  deletePlaylist: (id: string) => Promise<void>;
  addToPlaylist: (playlistId: string, songIds: string[]) => Promise<void>;
  removeFromPlaylist: (playlistId: string, songIndexes: number[]) => Promise<void>;
  /** Navidrome song search (for matching Spotify tracks on export); rejects when disconnected. */
  searchNavidromeSongs: (query: string) => Promise<Track[]>;

  // Favorites
  toggleStar: (id: string, type: 'song' | 'album', currentlyStarred: boolean) => Promise<boolean>;
}

const ServerContext = createContext<ServerContextType | null>(null);

const LEGACY_STORAGE_KEY = 'lumina-server-config';

const syncPlaylists = () => librarySync({ navidrome: true, spotify: false }, 'playlists').catch(() => {});

const notConnected = () => new Error('Navidrome is not connected');

export function ServerProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ServerState>({
    isConnected: false,
    isConnecting: false,
    error: null,
    serverUrl: null,
  });

  const [isRestoring, setIsRestoring] = useState(true);
  const [api, setApi] = useState<SubsonicAPI | null>(null);
  const [queueTracks, setQueueTracks] = useState<Track[]>([]);

  // Connect to server: the Rust library pings it (keep-alive client) and keeps
  // the credentials for list fetches; the TS API handles single-item calls.
  const connect = useCallback(async (config: ServerConfig): Promise<boolean> => {
    setState(prev => ({ ...prev, isConnecting: true, error: null }));
    const t0 = performance.now();
    try {
      await librarySubsonicConnect(config.url, config.username, config.password);
      perfMark('subsonic connect (ping)', t0);
      setApi(new SubsonicAPI(config));
      setState({ isConnected: true, isConnecting: false, error: null, serverUrl: config.url });
      saveCredentials(config).catch(() => {});
      return true;
    } catch (error) {
      setState(prev => ({
        ...prev,
        isConnecting: false,
        error: error instanceof Error ? error.message : (typeof error === 'string' ? error : 'Connection failed'),
      }));
      return false;
    }
  }, []);

  // Disconnect from server
  const disconnect = useCallback(() => {
    setApi(null);
    setQueueTracks([]);
    setState({ isConnected: false, isConnecting: false, error: null, serverUrl: null });
    librarySubsonicDisconnect().catch(() => {});
    clearCredentials().catch(() => {});
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  }, []);

  const addToQueue = useCallback((track: Track) => {
    setQueueTracks(prev => [...prev, track]);
  }, []);

  const updatePlaylistInfo = useCallback(async (id: string, name?: string, description?: string) => {
    if (!api) throw notConnected();
    try {
      await api.updatePlaylist(id, name, description);
      await syncPlaylists();
    } catch (error) {
      console.error('Failed to update playlist:', error);
      throw error;
    }
  }, [api]);

  const createPlaylist = useCallback(async (name: string, description?: string): Promise<Playlist> => {
    if (!api) throw notConnected();
    try {
      const playlist = await api.createPlaylist(name);
      if (description) {
        await api.updatePlaylist(playlist.id, undefined, description).catch(e => console.error('Failed to set playlist description:', e));
      }
      await syncPlaylists();
      return { ...playlist, desc: description || playlist.desc, source: 'navidrome' };
    } catch (error) {
      console.error('Failed to create playlist:', error);
      throw error;
    }
  }, [api]);

  const savePlaylistSongs = useCallback(async (name: string, songIds: string[], playlistId?: string): Promise<Playlist> => {
    if (!api) throw notConnected();
    try {
      let playlist: Playlist;
      try {
        playlist = await api.savePlaylistSongs(name, songIds, playlistId);
      } catch (e) {
        // The earlier export target may have been deleted on the server: make a fresh one.
        if (!playlistId) throw e;
        playlist = await api.savePlaylistSongs(name, songIds);
      }
      await syncPlaylists();
      return playlist;
    } catch (error) {
      console.error('Failed to save playlist:', error);
      throw error;
    }
  }, [api]);

  const deletePlaylist = useCallback(async (id: string): Promise<void> => {
    if (!api) throw notConnected();
    try {
      await api.deletePlaylist(id);
      await syncPlaylists();
    } catch (error) {
      console.error('Failed to delete playlist:', error);
      throw error;
    }
  }, [api]);

  const addToPlaylist = useCallback(async (playlistId: string, songIds: string[]): Promise<void> => {
    if (!api) throw notConnected();
    try {
      await api.addToPlaylist(playlistId, songIds);
      await syncPlaylists();
    } catch (error) {
      console.error('Failed to add to playlist:', error);
      throw error;
    }
  }, [api]);

  const removeFromPlaylist = useCallback(async (playlistId: string, songIndexes: number[]): Promise<void> => {
    if (!api) throw notConnected();
    try {
      await api.removeFromPlaylist(playlistId, songIndexes);
      // Without this the grid's track count stayed stale after a removal.
      await syncPlaylists();
    } catch (error) {
      console.error('Failed to remove from playlist:', error);
      throw error;
    }
  }, [api]);

  const searchNavidromeSongs = useCallback(async (query: string): Promise<Track[]> => {
    if (!api) throw notConnected();
    return (await api.search(query)).songs.map(t => ({ ...t, source: 'navidrome' as const }));
  }, [api]);

  // Toggle star status for a song or album; the Rust snapshot is patched at once
  // and the real starred list re-synced in the background.
  const toggleStar = useCallback(async (id: string, type: 'song' | 'album', currentlyStarred: boolean): Promise<boolean> => {
    if (!api) return false;
    try {
      if (currentlyStarred) await api.unstar(id, type);
      else await api.star(id, type);
      await librarySetLiked(id, !currentlyStarred).catch(() => {});
      librarySync({ navidrome: true, spotify: false }, 'starred').catch(() => {});
      return true;
    } catch (error) {
      console.error('Failed to toggle star:', error);
      return false;
    }
  }, [api]);

  // Auto-connect on mount if config exists (secure store, with legacy localStorage migration)
  useEffect(() => {
    (async () => {
      const creds = await loadCredentials().catch(() => null);
      setIsRestoring(false);
      if (creds) {
        connect(creds);
        return;
      }
      const legacy = localStorage.getItem(LEGACY_STORAGE_KEY);
      if (legacy) {
        try {
          const config: ServerConfig = JSON.parse(legacy);
          connect(config);
          saveCredentials(config).then(() => localStorage.removeItem(LEGACY_STORAGE_KEY)).catch(() => {});
        } catch {
          localStorage.removeItem(LEGACY_STORAGE_KEY);
        }
      }
    })();
  }, [connect]);

  const value = useMemo<ServerContextType>(() => ({
    isRestoring,
    state,
    api,
    connect,
    disconnect,
    queueTracks,
    setQueueTracks,
    addToQueue,
    updatePlaylistInfo,
    createPlaylist,
    savePlaylistSongs,
    deletePlaylist,
    addToPlaylist,
    removeFromPlaylist,
    searchNavidromeSongs,
    toggleStar,
  }), [
    isRestoring, state, api, connect, disconnect, queueTracks, setQueueTracks, addToQueue,
    updatePlaylistInfo, createPlaylist, savePlaylistSongs, deletePlaylist, addToPlaylist, removeFromPlaylist, searchNavidromeSongs, toggleStar,
  ]);

  return (
    <ServerContext.Provider value={value}>
      {children}
    </ServerContext.Provider>
  );
}

export function useServer() {
  const context = useContext(ServerContext);
  if (!context) {
    throw new Error('useServer must be used within a ServerProvider');
  }
  return context;
}
