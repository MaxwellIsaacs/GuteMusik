import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, ReactNode } from 'react';
import { Playlist, Track } from '../types';
import {
  LocalPlaylist, PlaylistDoc, addTracks as addTracksTo, createLocal, deleteLocal, duplicateLocal, emptyDoc,
  localToTrack, moveTrack, newLocalId, removeTrackAt, setNavidromeId as setNdId, sortLocal, toPlaylist, updateInfo,
} from '../services/playlists/localPlaylists';
import { loadPlaylistDoc, savePlaylistDoc } from '../services/playlists/playlistStore';
import { useServer } from './ServerContext';

// GuteMusik (local, mixed-source) playlists. The document lives in a ref so edits
// made in quick succession all build on the latest copy; state mirrors it for renders.

export interface LocalPlaylistsContextType {
  loaded: boolean;
  /** Newest-edited first, in the shared Playlist shape. */
  playlists: Playlist[];
  get(id: string): LocalPlaylist | undefined;
  /** The playlist's tracks as playable Tracks (Navidrome covers signed for the current server). */
  tracksOf(id: string): Track[];
  create(name: string, description?: string, tracks?: Track[]): Promise<Playlist>;
  update(id: string, info: { name?: string; description?: string }): Promise<void>;
  remove(id: string): Promise<void>;
  duplicate(id: string): Promise<Playlist | null>;
  addTracks(id: string, tracks: Track[]): Promise<{ added: number; skipped: number }>;
  removeAt(id: string, index: number): Promise<void>;
  move(id: string, from: number, to: number): Promise<void>;
  setNavidromeId(id: string, navidromeId: string): Promise<void>;
}

const Ctx = createContext<LocalPlaylistsContextType | null>(null);

const uuid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

export function LocalPlaylistsProvider({ children }: { children: ReactNode }) {
  const [doc, setDoc] = useState<PlaylistDoc>(emptyDoc);
  const [loaded, setLoaded] = useState(false);
  const docRef = useRef<PlaylistDoc>(doc);
  const ready = useRef<Promise<void> | null>(null);

  useEffect(() => {
    ready.current = loadPlaylistDoc().then(d => {
      docRef.current = d;
      setDoc(d);
      setLoaded(true);
    });
  }, []);

  // Edits wait for the load so an early add can't overwrite the file with an empty doc.
  const commit = useCallback(async (f: (d: PlaylistDoc) => PlaylistDoc) => {
    if (ready.current) await ready.current;
    const next = f(docRef.current);
    if (next === docRef.current) return;
    docRef.current = next;
    setDoc(next);
    await savePlaylistDoc(next);
  }, []);

  const { api } = useServer();
  const sign = useMemo(() => (api ? (id: string) => api.getCoverArtUrl(id) : null), [api]);

  const get = useCallback((id: string) => doc.playlists.find(p => p.id === id), [doc]);
  const tracksOf = useCallback((id: string) => (doc.playlists.find(p => p.id === id)?.tracks ?? []).map(t => localToTrack(t, sign)), [doc, sign]);

  const create = useCallback(async (name: string, description = '', tracks: Track[] = []) => {
    let made: LocalPlaylist | null = null;
    await commit(d => {
      const r = createLocal(d, { id: newLocalId(uuid()), name, description, tracks }, Date.now());
      made = r.playlist;
      return r.doc;
    });
    return toPlaylist(made!, sign);
  }, [commit, sign]);

  const update = useCallback((id: string, info: { name?: string; description?: string }) =>
    commit(d => updateInfo(d, id, info, Date.now())), [commit]);

  const remove = useCallback((id: string) => commit(d => deleteLocal(d, id)), [commit]);

  const duplicate = useCallback(async (id: string) => {
    let made: LocalPlaylist | null = null;
    await commit(d => {
      const r = duplicateLocal(d, id, newLocalId(uuid()), Date.now());
      made = r.playlist;
      return r.doc;
    });
    return made ? toPlaylist(made, sign) : null;
  }, [commit, sign]);

  const addTracks = useCallback(async (id: string, tracks: Track[]) => {
    let res = { added: 0, skipped: tracks.length };
    await commit(d => {
      const r = addTracksTo(d, id, tracks, Date.now());
      res = { added: r.added, skipped: r.skipped };
      return r.doc;
    });
    return res;
  }, [commit]);

  const removeAt = useCallback((id: string, index: number) => commit(d => removeTrackAt(d, id, index, Date.now())), [commit]);
  const move = useCallback((id: string, from: number, to: number) => commit(d => moveTrack(d, id, from, to, Date.now())), [commit]);
  const setNavidromeId = useCallback((id: string, navidromeId: string) => commit(d => setNdId(d, id, navidromeId, Date.now())), [commit]);

  const playlists = useMemo(() => sortLocal(doc.playlists).map(p => toPlaylist(p, sign)), [doc, sign]);

  const value = useMemo<LocalPlaylistsContextType>(() => ({
    loaded, playlists, get, tracksOf, create, update, remove, duplicate, addTracks, removeAt, move, setNavidromeId,
  }), [loaded, playlists, get, tracksOf, create, update, remove, duplicate, addTracks, removeAt, move, setNavidromeId]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLocalPlaylists(): LocalPlaylistsContextType {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useLocalPlaylists must be used within a LocalPlaylistsProvider');
  return ctx;
}
