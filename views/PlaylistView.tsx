import React, { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { NowPlayingBars } from '../components/NowPlayingBars';
import {
  HardDrives, CircleNotch, CloudSlash, PencilSimple, SpeakerHigh, ArrowsClockwise, Trash, XCircle, MusicNotesPlus,
  CaretUp, CaretDown, CopySimple, UploadSimple, Copy,
} from '@phosphor-icons/react';
import { PLACEHOLDER_COVER } from '../utils/placeholders';
import { coverAt } from '../utils/imageSize';
import { useVirtualRows } from '../hooks/useVirtualRows';
import { ChromeIcon } from '../components/ChromeIcon';
import { useServer } from '../context/ServerContext';
import { useAudio } from '../context/AudioContext';
import { Track, Playlist } from '../types';
import { TrackArtists } from '../components/ArtistLink';
import { useLibrary } from '../context/LibraryContext';
import { useLocalPlaylists } from '../context/LocalPlaylistsContext';
import { sourcesLabel } from '../services/library/library';
import { sourceOfId } from '../services/library/ids';
import { SourceDot } from '../components/SourceDot';
import { PlaylistCover, PlaylistMark } from '../components/PlaylistMark';
import { isLocalPlaylistId, isPlayable, shuffled } from '../services/playlists/localPlaylists';
import { PlaylistFilter, arrangePlaylists, countByKind, kindOf } from '../services/playlists/targets';
import { exportSummary, planExport } from '../services/playlists/exportMatch';

interface PlaylistViewProps {
  playlistId?: string;
  onPlayTrack: (track: Track, queue?: Track[]) => void;
  onNavigateToArtist: (id: string) => void;
  onContextMenu: (e: React.MouseEvent, item: any, type: string) => void;
  onToast: (msg: string) => void;
  onSelectPlaylist: (id: string) => void;
  onOpenAddMusic?: (playlist: Playlist) => void;
  scrollContainer?: React.RefObject<HTMLDivElement | null>;
}

// py-2.5 (20px) + 40px cover; rows are fixed-height so the list can be windowed.
const PLAYLIST_ROW_H = 60;

const crumb = 'text-[10px] font-mono tracking-wider text-white/25 uppercase';
const sep = <span className="w-0.5 h-0.5 rounded-full bg-white/15" />;
const iconBtn = 'flex items-center justify-center text-white/50 hover:text-white transition-colors duration-300 disabled:opacity-30 disabled:hover:text-white/50';

const FILTERS: { id: PlaylistFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'local', label: 'GuteMusik' },
  { id: 'navidrome', label: 'Navidrome' },
  { id: 'spotify', label: 'Spotify' },
];

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export const PlaylistView: React.FC<PlaylistViewProps> = ({ playlistId, onPlayTrack, onNavigateToArtist, onContextMenu, onToast, onSelectPlaylist, onOpenAddMusic, scrollContainer }) => {
  const server = useServer();
  const { updatePlaylistInfo, deletePlaylist, removeFromPlaylist } = server;
  const { hasAnySource, hasNavidrome, hasSpotify, playlists: serverPlaylists, isLoadingPlaylists, refreshPlaylists, getPlaylist, toggleStar, isReadOnlyPlaylist, starredTracks } = useLibrary();
  const local = useLocalPlaylists();
  const { state: audioState } = useAudio();
  const isLocal = isLocalPlaylistId(playlistId);
  const connected = useMemo(() => ({ navidrome: hasNavidrome, spotify: hasSpotify }), [hasNavidrome, hasSpotify]);

  const [remoteTracks, setRemoteTracks] = useState<Track[]>([]);
  const [isLoadingTracks, setIsLoadingTracks] = useState(false);
  const [selectedPlaylist, setSelectedPlaylist] = useState<Playlist | null>(null);
  const [editingPlaylistId, setEditingPlaylistId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [editingDesc, setEditingDesc] = useState('');
  const editInputRef = useRef<HTMLInputElement>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [filter, setFilter] = useState<PlaylistFilter>('all');
  const [busy, setBusy] = useState<null | 'copy' | 'export' | 'duplicate'>(null);
  const [likedOverride, setLikedOverride] = useState<Map<string, boolean>>(() => new Map());
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);

  // GuteMusik playlists read straight from the local store; others load from their source.
  const { tracksOf } = local;
  const localTracks = useMemo(() => (isLocal && playlistId ? tracksOf(playlistId) : []), [isLocal, playlistId, tracksOf]);
  const playlistTracks = isLocal ? localTracks : remoteTracks;

  // Snapshots don't carry liked state: read it from the merged starred list.
  const likedIds = useMemo(() => new Set(starredTracks.map(t => t.id)), [starredTracks]);
  const likedOf = (t: Track) => likedOverride.get(t.id) ?? (isLocal ? likedIds.has(t.id) : t.liked);

  const currentTrackId = audioState.currentTrack?.id;
  const isPlaying = audioState.isPlaying;
  const trackListRef = useRef<HTMLDivElement | null>(null);
  const trackWin = useVirtualRows(playlistTracks.length, PLAYLIST_ROW_H, scrollContainer, trackListRef);

  useEffect(() => {
    if (editingPlaylistId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingPlaylistId]);

  const canEdit = useCallback((id: string) => isLocalPlaylistId(id) || (!isReadOnlyPlaylist(id) && hasNavidrome), [isReadOnlyPlaylist, hasNavidrome]);

  const handleStartEdit = (e: React.MouseEvent, pl: Playlist) => {
    e.stopPropagation();
    setEditingPlaylistId(pl.id);
    setEditingName(pl.title);
    setEditingDesc(pl.desc || '');
  };

  const handleCancelEdit = () => {
    setEditingPlaylistId(null);
    setEditingName('');
    setEditingDesc('');
  };

  const handleSaveEdit = async (id: string) => {
    if (!editingName.trim()) {
      handleCancelEdit();
      return;
    }
    const name = editingName.trim();
    const desc = editingDesc.trim();
    try {
      if (isLocalPlaylistId(id)) {
        await local.update(id, { name, description: desc });
      } else {
        await updatePlaylistInfo(id, name, desc);
        if (selectedPlaylist && selectedPlaylist.id === id) setSelectedPlaylist({ ...selectedPlaylist, title: name, desc });
      }
      onToast('Playlist updated');
    } catch (e) {
      onToast(`Failed to update playlist: ${errText(e)}`);
    }
    handleCancelEdit();
  };

  const handleKeyDown = (e: React.KeyboardEvent, id: string) => {
    if (e.key === 'Enter') {
      handleSaveEdit(id);
    } else if (e.key === 'Escape') {
      handleCancelEdit();
    }
  };

  // Remote playlists: load tracks; a newer request (or unmount) drops the older result.
  useEffect(() => {
    if (!playlistId || isLocal) {
      setRemoteTracks([]);
      setSelectedPlaylist(null);
      return;
    }
    const ready = sourceOfId(playlistId) === 'spotify' ? hasSpotify : hasNavidrome;
    if (!ready) { setRemoteTracks([]); return; }
    let cancelled = false;
    setIsLoadingTracks(true);
    setRemoteTracks([]);
    getPlaylist(playlistId)
      .then(data => {
        if (cancelled) return;
        setSelectedPlaylist(data.playlist);
        setRemoteTracks(data.tracks);
      })
      .catch(err => {
        if (cancelled) return;
        console.error('Failed to load playlist:', err);
        onToast(`Failed to load playlist: ${errText(err)}`);
      })
      .finally(() => { if (!cancelled) setIsLoadingTracks(false); });
    return () => { cancelled = true; };
  }, [playlistId, isLocal, hasNavidrome, hasSpotify, getPlaylist, onToast]);

  const allPlaylists = useMemo(() => arrangePlaylists(local.playlists, serverPlaylists), [local.playlists, serverPlaylists]);
  const counts = useMemo(() => countByKind(allPlaylists), [allPlaylists]);
  const shown = useMemo(() => (filter === 'all' ? allPlaylists : allPlaylists.filter(p => kindOf(p) === filter)), [allPlaylists, filter]);

  // ═══════════════════════════════════════════════════════════════════════════════
  // INDEX VIEW — Grid of playlists (GuteMusik, Navidrome, Spotify)
  // ═══════════════════════════════════════════════════════════════════════════════
  if (!playlistId) {
    if (!hasAnySource && local.playlists.length === 0) {
      return (
        <div className="animate-fade-in pb-40 flex flex-col items-center justify-center min-h-[60vh]">
          <CloudSlash size={64} weight="light" className="text-white/20 mb-6" />
          <h2 className="text-2xl font-bold text-white/60 mb-2">Not Connected</h2>
          <p className="text-white/40 text-sm">Connect Navidrome or Spotify in Settings.</p>
        </div>
      );
    }
    if (isLoadingPlaylists && allPlaylists.length === 0) {
      return (
        <div className="animate-fade-in pb-40 flex flex-col items-center justify-center min-h-[60vh]">
          <CircleNotch size={48} weight="light" className="text-white/40 animate-spin mb-4" />
          <p className="text-white/40 text-sm">Loading playlists...</p>
        </div>
      );
    }

    return (
        <div className="animate-fade-in pb-40">
            {/* Header — matches Artists/Library pages */}
            <header className="flex items-end justify-between mb-12 sticky top-0 z-20 py-4 select-none sticky-scrim">
                <div>
                    <h1 className="text-7xl font-medium tracking-tighter text-white mb-2">Playlists</h1>
                    <p className="text-white/50 text-sm tracking-wide font-mono flex items-center gap-3">
                        <span className="flex items-center gap-1.5"><HardDrives size={14} weight="light"/> {sourcesLabel(hasNavidrome, hasSpotify)}</span>
                        <span className="w-1 h-1 rounded-full bg-white/30"></span>
                        <span>{allPlaylists.length} COLLECTIONS</span>
                        {isLoadingPlaylists && <CircleNotch size={12} weight="bold" className="animate-spin ml-2" />}
                    </p>
                </div>
                <div className="flex gap-2">
                    {FILTERS.filter(f => f.id === 'all' || counts[f.id as keyof typeof counts] > 0).map(f => (
                      <button
                        key={f.id}
                        onClick={() => setFilter(f.id)}
                        className={`px-5 py-2 rounded-full border text-xs font-bold uppercase transition-colors ${
                          filter === f.id ? 'border-white/20 bg-white text-black' : 'border-white/10 bg-transparent text-white/50 hover:text-white hover:border-white/40'
                        }`}
                      >
                        {f.label}
                      </button>
                    ))}
                    <button
                        onClick={() => refreshPlaylists()}
                        disabled={isLoadingPlaylists || !hasAnySource}
                        className="px-4 py-2 rounded-full border border-white/10 bg-transparent text-xs font-bold uppercase text-white/50 hover:text-white hover:border-white/40 transition-colors flex items-center gap-2 disabled:opacity-50"
                        title="Refresh server playlists"
                    >
                        <ArrowsClockwise size={13} weight="light" className={isLoadingPlaylists ? 'animate-spin' : ''} />
                    </button>
                </div>
            </header>

            {shown.length === 0 ? (
              <div className="flex flex-col items-center justify-center min-h-[40vh]">
                <p className="text-white/40 text-sm">No playlists found.</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-x-5 gap-y-8">
                  {shown.map((pl) => (
                      <div
                          key={pl.id}
                          onClick={() => editingPlaylistId === pl.id ? undefined : onSelectPlaylist(pl.id)}
                          onContextMenu={(e) => onContextMenu(e, pl, 'Playlist')}
                          className="group cursor-pointer"
                      >
                          <div className="aspect-square w-full overflow-hidden bg-neutral-800 relative">
                              <PlaylistCover playlist={pl} size={200} imgClassName="transition-transform duration-500 group-hover:scale-105" />
                              <div className="absolute inset-0 bg-gradient-to-t from-black/50 via-transparent to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-200" />
                              <div className="absolute bottom-2 left-2 px-1.5 py-0.5 bg-black/60 rounded text-[9px] font-mono text-white/80 opacity-0 group-hover:opacity-100 transition-opacity">
                                  {pl.count}
                              </div>
                          </div>

                          {editingPlaylistId === pl.id ? (
                            <div className="space-y-2 mt-3" onClick={(e) => e.stopPropagation()}>
                              <input
                                ref={editInputRef}
                                type="text"
                                value={editingName}
                                onChange={(e) => setEditingName(e.target.value)}
                                onKeyDown={(e) => handleKeyDown(e, pl.id)}
                                placeholder="Playlist name"
                                className="w-full bg-white/5 border border-white/5 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:bg-white/10 focus:border-white/20 transition-colors"
                              />
                              <input
                                type="text"
                                value={editingDesc}
                                onChange={(e) => setEditingDesc(e.target.value)}
                                onKeyDown={(e) => handleKeyDown(e, pl.id)}
                                placeholder="Description (optional)"
                                className="w-full bg-white/5 border border-white/5 rounded-lg px-3 py-1.5 text-xs text-white/70 focus:outline-none focus:bg-white/10 focus:border-white/20 transition-colors"
                              />
                              <div className="flex gap-3 text-[10px] font-mono uppercase tracking-wider">
                                <button onClick={() => handleSaveEdit(pl.id)} className="text-white/60 hover:text-white transition-colors">Save</button>
                                <button onClick={handleCancelEdit} className="text-white/30 hover:text-white transition-colors">Cancel</button>
                              </div>
                            </div>
                          ) : (
                            <div className="mt-3">
                              <div className="flex items-center gap-1.5">
                                <PlaylistMark playlist={pl} className="flex-shrink-0" />
                                <h3 className="text-sm font-normal text-white leading-snug truncate">{pl.title}</h3>
                                {canEdit(pl.id) && (
                                <button
                                  onClick={(e) => handleStartEdit(e, pl)}
                                  className="flex-shrink-0 p-1 rounded-full opacity-0 group-hover:opacity-100 hover:bg-white/10 text-white/30 hover:text-white transition-opacity"
                                  title="Edit playlist"
                                >
                                  <PencilSimple size={12} weight="light" />
                                </button>
                                )}
                              </div>
                              <p className="text-white/30 text-xs mt-1">{pl.count} tracks</p>
                            </div>
                          )}
                      </div>
                  ))}
              </div>
            )}
        </div>
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════════
  // DETAIL VIEW
  // ═══════════════════════════════════════════════════════════════════════════════
  const playlist: Playlist | undefined = isLocal
    ? local.playlists.find(p => p.id === playlistId)
    : (selectedPlaylist && selectedPlaylist.id === playlistId ? selectedPlaylist : null) || serverPlaylists.find(p => p.id === playlistId);
  const kind = playlist ? kindOf(playlist) : sourceOfId(playlistId) === 'spotify' ? 'spotify' : 'navidrome';
  const sourceReady = isLocal || (kind === 'spotify' ? hasSpotify : hasNavidrome);
  const editable = canEdit(playlistId);

  if (!playlist) {
    if ((isLocal && !local.loaded) || (isLoadingTracks && !isLocal)) {
      return (
        <div className="animate-fade-in pb-40 flex flex-col items-center justify-center min-h-[60vh]">
          <CircleNotch size={32} weight="light" className="text-white/40 animate-spin" />
        </div>
      );
    }
    return (
      <div className="animate-fade-in pb-40 flex flex-col items-center justify-center min-h-[60vh]">
        <p className="text-white/40 text-sm">{sourceReady ? 'Playlist not found.' : `${kind === 'spotify' ? 'Spotify' : 'Navidrome'} is not connected.`}</p>
      </div>
    );
  }

  const unplayable = playlistTracks.filter(t => !isPlayable(t, connected)).length;
  const playable = (list: Track[]) => list.filter(t => isPlayable(t, connected));
  const unavailableMsg = (t: Track) => ((t.source ?? sourceOfId(t.id)) === 'spotify' ? 'Spotify is not signed in' : 'Navidrome is not connected');

  const playFrom = (track: Track) => {
    if (!isPlayable(track, connected)) { onToast(unavailableMsg(track)); return; }
    onPlayTrack(track, playable(playlistTracks));
  };
  const playAll = (shuffle: boolean) => {
    const q = playable(playlistTracks);
    if (q.length === 0) { onToast(playlistTracks.length ? 'No playable tracks: connect their source' : 'Playlist is empty'); return; }
    const order = shuffle ? shuffled(q) : q;
    onPlayTrack(order[0], order);
  };

  const copyToLocal = async () => {
    if (busy || playlistTracks.length === 0) return;
    setBusy('copy');
    try {
      const pl = await local.create(playlist.title, playlist.desc, playlistTracks);
      onToast(`Copied ${pl.count} tracks to a GuteMusik playlist`);
      onSelectPlaylist(pl.id);
    } catch (e) {
      onToast(`Copy failed: ${errText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const duplicate = async () => {
    if (busy) return;
    setBusy('duplicate');
    try {
      const pl = await local.duplicate(playlistId);
      if (pl) { onToast(`Duplicated as "${pl.title}"`); onSelectPlaylist(pl.id); }
    } catch (e) {
      onToast(`Duplicate failed: ${errText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const exportToNavidrome = async () => {
    const lp = local.get(playlistId);
    if (busy || !lp || !hasNavidrome) return;
    setBusy('export');
    try {
      const plan = await planExport(playlistTracks, starredTracks, server.searchNavidromeSongs);
      if (plan.songIds.length === 0) {
        onToast(plan.unmatched.length ? `Nothing to export: none of the ${plan.unmatched.length} Spotify tracks are on Navidrome` : 'Playlist is empty');
        return;
      }
      const nd = await server.savePlaylistSongs(lp.name, plan.songIds, lp.navidromeId);
      if (lp.description) await updatePlaylistInfo(nd.id, undefined, lp.description).catch(() => {});
      await local.setNavidromeId(playlistId, nd.id);
      onToast(exportSummary(plan, lp.name));
    } catch (e) {
      onToast(`Export failed: ${errText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const removeTrack = async (i: number) => {
    try {
      if (isLocal) await local.removeAt(playlistId, i);
      else {
        await removeFromPlaylist(playlistId, [i]);
        setRemoteTracks(prev => prev.filter((_, idx) => idx !== i));
      }
      onToast('Removed from playlist');
    } catch (e) {
      onToast(`Failed to remove track: ${errText(e)}`);
    }
  };

  const move = (from: number, to: number) => {
    if (!isLocal || to < 0 || to >= playlistTracks.length) return;
    local.move(playlistId, from, to).catch(e => onToast(`Reorder failed: ${errText(e)}`));
  };

  const handleDelete = async () => {
    try {
      if (isLocal) await local.remove(playlistId);
      else await deletePlaylist(playlistId);
      onToast('Playlist deleted');
      setConfirmDeleteId(null);
      onSelectPlaylist('');
    } catch (e) {
      onToast(`Failed to delete playlist: ${errText(e)}`);
    }
  };

  const trackCount = isLoadingTracks && playlistTracks.length === 0 ? playlist.count : playlistTracks.length;
  const kindLabel = kind === 'local' ? 'GuteMusik playlist' : kind === 'spotify' ? 'Spotify playlist, read only' : 'Navidrome playlist';
  const exportedTo = isLocal ? local.get(playlistId)?.navidromeId : undefined;

  return (
    <div className="animate-fade-in -mx-10 -mt-4 pb-40">

      {/* ═══════════════ HERO — Cover + Info side by side ═══════════════ */}
      <div className="px-10 lg:px-14 pt-8 pb-12">
        <div className="flex gap-10 lg:gap-14 items-start">

          <div className="flex-shrink-0">
            <div className="w-64 h-64 lg:w-80 lg:h-80 overflow-hidden shadow-2xl shadow-black/50 relative bg-neutral-900">
              <PlaylistCover playlist={playlist} size={320} />
            </div>
          </div>

          <div className="flex-1 min-w-0 pt-4 lg:pt-8">

            {/* Crumbs */}
            <div className="flex items-center gap-2.5 mb-5 flex-wrap">
              <PlaylistMark playlist={playlist} />
              <span className={crumb}>{kindLabel}</span>
              {sep}
              <span className={crumb}>{trackCount} tracks</span>
              {isLocal && unplayable > 0 && (<>{sep}<span className={crumb}>{unplayable} unavailable</span></>)}
              {exportedTo && (<>{sep}<span className={crumb}>On Navidrome</span></>)}
            </div>

            {/* Title (editable) */}
            {editable && editingPlaylistId === playlist.id ? (
              <div className="mb-6 max-w-lg">
                <input
                  ref={editInputRef}
                  type="text"
                  value={editingName}
                  onChange={(e) => setEditingName(e.target.value)}
                  onKeyDown={(e) => handleKeyDown(e, playlist.id)}
                  placeholder="Playlist name"
                  className="w-full bg-white/5 border border-white/5 rounded-xl px-5 py-3 text-2xl font-light tracking-tight text-white focus:outline-none focus:bg-white/10 focus:border-white/20 transition-colors mb-3"
                />
                <textarea
                  value={editingDesc}
                  onChange={(e) => setEditingDesc(e.target.value)}
                  placeholder="Description (optional)"
                  rows={3}
                  className="w-full bg-white/5 border border-white/5 rounded-xl px-5 py-3 text-sm text-white/70 focus:outline-none focus:bg-white/10 focus:border-white/20 transition-colors resize-none"
                />
                <div className="flex gap-3 mt-3">
                  <button
                    onClick={() => handleSaveEdit(playlist.id)}
                    className="px-5 py-2 rounded-full bg-white text-black text-xs font-bold uppercase hover:bg-white/90 transition-colors"
                  >
                    Save
                  </button>
                  <button
                    onClick={handleCancelEdit}
                    className="px-5 py-2 rounded-full border border-white/10 text-white/60 text-xs font-bold uppercase hover:text-white hover:border-white/20 transition-colors"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="group/title flex items-start gap-3 mb-4">
                <h1
                  className="text-4xl sm:text-5xl lg:text-6xl font-light text-white leading-[0.95] tracking-tight max-w-2xl"
                  style={{ fontFamily: 'var(--font-serif)' }}
                  title={playlist.title}
                >
                  {playlist.title}
                </h1>
                {editable && (
                <button
                  onClick={(e) => handleStartEdit(e, playlist)}
                  className="flex-shrink-0 p-2 rounded-full opacity-0 group-hover/title:opacity-100 hover:bg-white/10 text-white/40 hover:text-white transition-colors mt-2"
                  title="Rename playlist"
                >
                  <PencilSimple size={16} weight="light" />
                </button>
                )}
              </div>
            )}

            {editingPlaylistId !== playlist.id && playlist.desc ? (
              <p className="text-sm text-white/35 leading-relaxed mb-8 max-w-lg" style={{ fontFamily: 'var(--font-serif)' }}>
                {playlist.desc}
              </p>
            ) : editingPlaylistId !== playlist.id ? <div className="mb-8" /> : null}

            {/* Actions — icon-only, matching Artist detail page */}
            <div className="flex items-center gap-6 mb-8">
              <button onClick={() => playAll(false)} className={iconBtn} title="Play all" disabled={playlistTracks.length === 0}>
                <ChromeIcon name="play" size={22} />
              </button>
              <button onClick={() => playAll(true)} className={iconBtn} title="Shuffle" disabled={playlistTracks.length === 0}>
                <ChromeIcon name="shuffle" size={20} />
              </button>
              {editable && (
                <button onClick={() => onOpenAddMusic?.(playlist)} className={iconBtn} title="Add music">
                  <MusicNotesPlus size={22} weight="light" />
                </button>
              )}
              {!isLocal && (
                <button onClick={copyToLocal} className={iconBtn} disabled={!!busy || playlistTracks.length === 0} title="Copy to new GuteMusik playlist (editable, mixed)">
                  {busy === 'copy' ? <CircleNotch size={20} className="animate-spin" /> : <CopySimple size={21} weight="light" />}
                </button>
              )}
              {isLocal && (
                <button onClick={duplicate} className={iconBtn} disabled={!!busy} title="Duplicate">
                  {busy === 'duplicate' ? <CircleNotch size={20} className="animate-spin" /> : <Copy size={21} weight="light" />}
                </button>
              )}
              {isLocal && (
                <button
                  onClick={exportToNavidrome}
                  className={iconBtn}
                  disabled={!!busy || !hasNavidrome || playlistTracks.length === 0}
                  title={hasNavidrome ? (exportedTo ? 'Update the Navidrome copy' : 'Export to Navidrome') : 'Connect Navidrome to export'}
                >
                  {busy === 'export' ? <CircleNotch size={20} className="animate-spin" /> : <UploadSimple size={21} weight="light" />}
                </button>
              )}
            </div>

            {/* Delete */}
            {!editable ? null : confirmDeleteId === playlistId ? (
              <div className="flex items-center gap-4">
                <span className="text-xs text-red-400">Delete this playlist?</span>
                <button onClick={handleDelete} className="text-[10px] font-mono text-red-400 hover:text-red-300 transition-colors uppercase tracking-wider">
                  Confirm
                </button>
                <button onClick={() => setConfirmDeleteId(null)} className="text-[10px] font-mono text-white/30 hover:text-white/60 transition-colors uppercase tracking-wider">
                  Cancel
                </button>
              </div>
            ) : (
              <button
                onClick={() => setConfirmDeleteId(playlistId)}
                className="text-[10px] font-mono text-white/20 hover:text-red-400 transition-colors uppercase tracking-wider flex items-center gap-1.5"
              >
                <Trash size={11} weight="light" /> Delete Playlist
              </button>
            )}

          </div>
        </div>
      </div>

      {/* ═══════════════ TRACKS ═══════════════ */}
      <div className="px-10 lg:px-14 pb-20">
        <div className="flex items-center gap-3 mb-8">
          <span className="text-[10px] font-mono uppercase tracking-[0.3em] text-white/20">Tracks</span>
          <span className="text-[10px] font-mono text-white/10">{playlistTracks.length}</span>
          {isLocal && playlistTracks.length > 1 && <span className="text-[10px] font-mono text-white/15 ml-auto">Drag to reorder</span>}
        </div>

        {playlist.itemsHidden ? (
          <div className="flex flex-col items-center justify-center min-h-[20vh]">
            <p className="text-white/40 text-sm">Spotify only shares the tracks of playlists you own or collaborate on.</p>
          </div>
        ) : !sourceReady ? (
          <div className="flex flex-col items-center justify-center min-h-[20vh]">
            <p className="text-white/40 text-sm">{kind === 'spotify' ? 'Sign in to Spotify' : 'Connect Navidrome'} to see these tracks.</p>
          </div>
        ) : isLoadingTracks && playlistTracks.length === 0 ? (
          <div className="flex items-center justify-center min-h-[20vh]">
            <CircleNotch size={28} weight="light" className="text-white/30 animate-spin" />
          </div>
        ) : playlistTracks.length === 0 ? (
          <div className="flex flex-col items-center justify-center min-h-[20vh] gap-4">
            <p className="text-white/40 text-sm">No tracks in this playlist.</p>
            {editable && (
              <button onClick={() => onOpenAddMusic?.(playlist)} className="text-[10px] font-mono uppercase tracking-wider text-white/40 hover:text-white transition-colors">
                Add music
              </button>
            )}
          </div>
        ) : (
          /* Windowed: a 2,000-track playlist mounts ~30 rows, not 2,000 (and 2,000 <img>s). */
          <div ref={trackListRef} style={{ height: trackWin.totalHeight, position: 'relative' }}>
          <div className="flex flex-col" style={{ transform: `translateY(${trackWin.topPad}px)` }}>
            {playlistTracks.slice(trackWin.start, trackWin.end).map((track, j) => {
              const i = trackWin.start + j;
              const isCurrentTrack = track.id === currentTrackId;
              const ok = isPlayable(track, connected);
              const liked = likedOf(track);
              const dropHere = dragFrom !== null && dragOver === i && dragFrom !== i;
              return (
                <div
                  // Playlists can hold the same track twice: the index keeps keys unique.
                  key={`${i}:${track.id}`}
                  onClick={() => playFrom(track)}
                  onContextMenu={(e) => onContextMenu(e, liked === track.liked ? track : { ...track, liked }, 'Track')}
                  draggable={isLocal}
                  onDragStart={isLocal ? (e) => { setDragFrom(i); e.dataTransfer.effectAllowed = 'move'; } : undefined}
                  onDragOver={isLocal ? (e) => { e.preventDefault(); if (dragOver !== i) setDragOver(i); } : undefined}
                  onDrop={isLocal ? (e) => { e.preventDefault(); if (dragFrom !== null) move(dragFrom, i); setDragFrom(null); setDragOver(null); } : undefined}
                  onDragEnd={isLocal ? () => { setDragFrom(null); setDragOver(null); } : undefined}
                  title={ok ? undefined : unavailableMsg(track)}
                  className={`group flex items-center gap-3 py-2.5 px-3 rounded-lg cursor-pointer transition-colors ${
                    isCurrentTrack ? 'bg-white/[0.06]' : 'hover:bg-white/[0.04]'
                  } ${ok && dragFrom !== i ? '' : 'opacity-35'} ${dropHere ? 'shadow-[inset_0_2px_0_0_rgb(168,85,247)]' : ''}`}
                  style={{ height: PLAYLIST_ROW_H }}
                >
                  <span className="w-6 text-center text-sm font-mono flex items-center justify-center">
                    {isCurrentTrack ? (
                      isPlaying ? <NowPlayingBars /> : <SpeakerHigh size={14} weight="fill" className="text-white" />
                    ) : (
                      <span className="text-[10px] text-white/20 font-mono">{String(i + 1).padStart(2, '0')}</span>
                    )}
                  </span>

                  <div className="w-10 h-10 rounded overflow-hidden bg-neutral-800 flex-shrink-0">
                    <img
                      src={coverAt(track.cover, 40) || PLACEHOLDER_COVER}
                      width={40} height={40}
                      loading="lazy"
                      decoding="async"
                      draggable={false}
                      className="w-full h-full object-cover"
                      alt={track.title}
                      onError={(e) => { (e.target as HTMLImageElement).src = PLACEHOLDER_COVER; }}
                    />
                  </div>

                  <div className="flex-1 min-w-0">
                    <p className={`text-sm truncate ${isCurrentTrack ? 'text-white' : 'text-white/70'}`}>{track.title}</p>
                    <p className="text-xs text-white/30 truncate">
                      {isLocal && <SourceDot source={track.source ?? sourceOfId(track.id)} className="mr-1.5 align-middle" />}
                      <TrackArtists track={track} onNavigate={onNavigateToArtist} />
                    </p>
                  </div>

                  <div className="hidden md:block w-1/4 text-xs text-white/20 truncate">{track.album}</div>

                  <span className="text-[10px] font-mono text-white/20 tabular-nums w-12 text-right">{track.duration}</span>

                  {isLocal && (
                    <div className="flex flex-col opacity-0 group-hover:opacity-100 transition-opacity">
                      <button
                        onClick={(e) => { e.stopPropagation(); move(i, i - 1); }}
                        disabled={i === 0}
                        className="text-white/30 hover:text-white disabled:opacity-20 leading-none"
                        title="Move up"
                      >
                        <CaretUp size={11} weight="bold" />
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); move(i, i + 1); }}
                        disabled={i === playlistTracks.length - 1}
                        className="text-white/30 hover:text-white disabled:opacity-20 leading-none"
                        title="Move down"
                      >
                        <CaretDown size={11} weight="bold" />
                      </button>
                    </div>
                  )}

                  <button
                    onClick={async (e) => {
                      e.stopPropagation();
                      const success = await toggleStar(track.id, 'song', liked);
                      if (success) {
                        setLikedOverride(prev => new Map(prev).set(track.id, !liked));
                        onToast(liked ? 'Removed from favorites' : 'Added to favorites');
                      } else {
                        onToast('Failed to update favorite');
                      }
                    }}
                    className={`w-7 h-7 flex items-center justify-center rounded-full hover:bg-white/10 transition-colors ${liked ? 'text-rose-500' : 'text-white/20 hover:text-white opacity-0 group-hover:opacity-100'}`}
                  >
                    <ChromeIcon name="heart" size={14} className={liked ? 'opacity-100' : 'opacity-50'} />
                  </button>

                  {editable && (
                  <button
                    onClick={(e) => { e.stopPropagation(); removeTrack(i); }}
                    className="w-7 h-7 flex items-center justify-center rounded-full hover:bg-white/10 transition-colors text-white/20 hover:text-red-400 opacity-0 group-hover:opacity-100"
                    title="Remove from playlist"
                  >
                    <XCircle size={14} weight="light" />
                  </button>
                  )}
                </div>
              );
            })}
          </div>
          </div>
        )}
      </div>
    </div>
  );
};
