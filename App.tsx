import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { ArrowLeft, ArrowRight, X } from '@phosphor-icons/react';
import { ChromeIcon } from './components/ChromeIcon';
import { Sidebar } from './components/Sidebar';
import { PlayerCapsule } from './components/PlayerCapsule';
import { FullScreenPlayer } from './components/FullScreenPlayer';
import { Toast } from './components/ui/Toast';
import { ContextMenu } from './components/ui/ContextMenu';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { LibraryView } from './views/LibraryView';
import { DiscoverView } from './views/DiscoverView';
import { PlaylistView } from './views/PlaylistView';
import { QueueView } from './views/QueueView';
import { ArtistView } from './views/ArtistView';
import { AlbumView } from './views/AlbumView';
import { SearchView } from './views/SearchView';
import { ServerConfig } from './views/ServerConfig';
import { SetupWizard, SETUP_DONE_KEY } from './components/SetupWizard';
import { migrateLegacyHook } from './services/nowPlayingSettings';
import { AddMusicWizard } from './views/AddMusicWizard';
import { NewPlaylistWizard, NewPlaylistKind } from './components/NewPlaylistWizard';
import { useLocalPlaylists } from './context/LocalPlaylistsContext';
import { isLocalPlaylistId } from './services/playlists/localPlaylists';
import { ViewState, ContextMenuState, Playlist, PluginDefinition, Track } from './types';
import { useAudio } from './context/AudioContext';
import { useServer } from './context/ServerContext';
import { useLibrary } from './context/LibraryContext';
import { sourceOfId } from './services/library/ids';
import { SAVE_ALBUM_ACTION, UNSAVE_ALBUM_ACTION, toggleAlbumSave } from './services/library/albumSave';
import { PIN_ACTION, UNPIN_ACTION, getHomeLayout, setHomeLayout, pinFromItem, pinItem, unpinItem, PinKind } from './services/homeLayout';
import { builtinPlugins } from './plugins';
import { initPluginAPI, loadInstalledPlugins, importPlugin, importPluginFolder, removePlugin, getDynamicPlugins, getInstalledPlugins, getPluginLoadError } from './services/pluginLoader';
import { PluginProvider, PluginHostCallbacksProvider, PluginHostCallbacks, PluginViewHost } from './context/PluginContext';
import { PluginServices } from './components/PluginServices';
import { PlayLogger } from './components/PlayLogger';
import { RADIO_ACTION, PLUGIN_ID as RADIO_ID, seedFromMenuItem, startRadio } from './plugins/radio/runtime';

interface NavEntry {
  view: ViewState;
  artistId?: string;
  albumId?: string;
  playlistId?: string;
  scrollTop: number;
}

const DISABLED_PLUGINS_KEY = 'gutemusik:disabled-plugins';

function loadStringArray(key: string): string[] {
  try { return JSON.parse(localStorage.getItem(key) || '[]'); } catch { return []; }
}

// The scrobble-based Stats replaced both old stats plugins (`stats`, `spotify-stats`)
// under the `stats` id; a "disabled" left over from either must not hide it.
const STATS_V2_KEY = 'gutemusik:stats-v2-migrated';
function loadDisabledPlugins(): string[] {
  const list = loadStringArray(DISABLED_PLUGINS_KEY);
  try {
    if (localStorage.getItem(STATS_V2_KEY)) return list;
    localStorage.setItem(STATS_V2_KEY, '1');
    const next = list.filter(id => id !== 'stats' && id !== 'spotify-stats');
    if (next.length !== list.length) localStorage.setItem(DISABLED_PLUGINS_KEY, JSON.stringify(next));
    return next;
  } catch { return list; }
}

// Initialize plugin API once at module load
initPluginAPI();

const App = () => {
  const { state: audioState, playTrack, togglePlay, next: nextTrack, previous: previousTrack, toggleMute, setVolume } = useAudio();
  const serverContext = useServer();
  const { addToQueue, createPlaylist, addToPlaylist } = serverContext;
  const { search, searchLocal, clearSearch, toggleStar, setAlbumSaved, albums, playlists, isReadOnlyPlaylist, starredTracks, hasNavidrome, hasAnySource, spotify } = useLibrary();
  const localPlaylists = useLocalPlaylists();
  const { addTracks: addLocalTracks, create: createLocalPlaylist } = localPlaylists;
  // Perf harness: `dev_autoplay` only exists in `dev-hooks` Rust builds; elsewhere
  // the invoke rejects and nothing happens. "navidrome" plays the first track of
  // the first Navidrome album once the server is connected.
  const autoplayedRef = useRef(false);
  const { api: devApi } = serverContext;
  useEffect(() => {
    if (autoplayedRef.current || albums.length === 0) return;
    invoke<string | null>('dev_autoplay').then(async id => {
      if (!id || autoplayedRef.current) return;
      if (id === 'navidrome') {
        const album = albums.filter(a => !a.id.startsWith('spotify:')).sort((a, b) => b.trackCount - a.trackCount)[0];
        if (!album || !devApi) return;
        const { tracks } = await devApi.getAlbum(album.id);
        if (tracks.length === 0 || autoplayedRef.current) return;
        autoplayedRef.current = true;
        playTrack(tracks[0], tracks);
        return;
      }
      const track = starredTracks.find(t => t.id === id);
      if (!track) return;
      autoplayedRef.current = true;
      playTrack(track, starredTracks);
    }).catch(() => {});
  }, [albums, starredTracks, devApi, playTrack]);
  // Latest values for handlers that must stay referentially stable (so memoized
  // views and cards are not re-rendered by App's own state changes).
  const volumeRef = useRef(audioState.volume);
  volumeRef.current = audioState.volume;
  const albumsRef = useRef(albums);
  albumsRef.current = albums;

  // Plugin management state
  const [disabledPlugins, setDisabledPlugins] = useState<string[]>(loadDisabledPlugins);
  const [dynamicPlugins, setDynamicPlugins] = useState<PluginDefinition[]>([]);

  // Load dynamic plugins on mount
  useEffect(() => {
    const loaded = loadInstalledPlugins();
    setDynamicPlugins(loaded);
    const failed = getInstalledPlugins().filter(p => getPluginLoadError(p.manifest.id));
    if (failed.length) showToast(`Plugin ${failed[0].manifest.name} failed to load: ${getPluginLoadError(failed[0].manifest.id)}`);
  }, []);

  // Merge built-in and dynamic plugins (dynamic/imported plugins override built-in with same ID)
  const plugins = useMemo(() => {
    const byId = new Map<string, PluginDefinition>();
    for (const p of builtinPlugins) byId.set(p.id, p);
    for (const p of dynamicPlugins) byId.set(p.id, p); // Override built-in
    return Array.from(byId.values());
  }, [dynamicPlugins]);
  const enabledPlugins = useMemo(() => plugins.filter(p => !disabledPlugins.includes(p.id)), [plugins, disabledPlugins]);
  const radioEnabled = enabledPlugins.some(p => p.id === RADIO_ID);

  // Search state
  const [searchInput, setSearchInput] = useState('');
  const searchTimeoutRef = useRef<number | null>(null);

  // Instant local search on every keystroke (cached library, in Rust); the
  // remote search on both sources is debounced behind it.
  useEffect(() => {
    if (searchTimeoutRef.current) {
      clearTimeout(searchTimeoutRef.current);
    }

    if (searchInput.trim()) {
      searchLocal(searchInput);
      searchTimeoutRef.current = window.setTimeout(() => {
        search(searchInput);
      }, 300);
    } else {
      clearSearch();
    }

    return () => {
      if (searchTimeoutRef.current) {
        clearTimeout(searchTimeoutRef.current);
      }
    };
  }, [searchInput, search, searchLocal, clearSearch]);

  // Check if search is active
  const isSearchActive = searchInput.trim().length > 0;

  // State
  const [activeTab, setActiveTab] = useState<ViewState>('Discover');
  const [navHistory, setNavHistory] = useState<NavEntry[]>([{ view: 'Discover', scrollTop: 0 }]);
  const [navIndex, setNavIndex] = useState(0);
  const [isPlayerExpanded, setIsPlayerExpanded] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [showWizard, setShowWizard] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [addMusicPlaylist, setAddMusicPlaylist] = useState<Playlist | null>(null);
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<string | undefined>(undefined);
  const [selectedArtistId, setSelectedArtistId] = useState<string | undefined>(undefined);
  const [selectedAlbumId, setSelectedAlbumId] = useState<string | undefined>(undefined);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // First run: open setup once both sources have settled with nothing connected.
  // Installs that already have a source are marked done without showing it.
  const setupDecided = useRef(localStorage.getItem(SETUP_DONE_KEY) !== null);
  useEffect(() => {
    if (setupDecided.current) return;
    if (serverContext.isRestoring || serverContext.state.isConnecting || spotify.status === 'checking') return;
    setupDecided.current = true;
    if (hasAnySource) localStorage.setItem(SETUP_DONE_KEY, '1');
    else setSetupOpen(true);
  }, [serverContext.isRestoring, serverContext.state.isConnecting, spotify.status, hasAnySource]);
  const finishSetup = useCallback(() => {
    localStorage.setItem(SETUP_DONE_KEY, '1');
    setSetupOpen(false);
  }, []);
  const openSetup = useCallback(() => setSetupOpen(true), []);
  // A track-change command from an older build moves into Rust (one prompt).
  useEffect(() => { void migrateLegacyHook(cmd => invoke<boolean>('media_set_hook', { cmd })); }, []);

  // Pending scroll position to restore after back/forward navigation
  const pendingScrollRef = useRef<number | null>(null);
  const navIndexRef = useRef(navIndex);
  navIndexRef.current = navIndex;

  // Ref for the scrollable view container
  const viewContainerRef = useRef<HTMLDivElement>(null);

  // Ref for keyboard handler to avoid stale closures
  const isPlayerExpandedRef = useRef(isPlayerExpanded);

  useEffect(() => {
    isPlayerExpandedRef.current = isPlayerExpanded;
  }, [isPlayerExpanded]);

  // Actions (memoized with useCallback)
  const showToast = useCallback((message: string) => {
    setToastMessage(message);
    setTimeout(() => setToastMessage(null), 3000);
  }, []);

  // Warn when connected to a remote server over plain HTTP. Localhost is fine.
  const warnedUrlRef = useRef<string | null>(null);
  useEffect(() => {
    const url = serverContext.state.serverUrl;
    if (!serverContext.state.isConnected || !url) {
      warnedUrlRef.current = null;
      return;
    }
    if (warnedUrlRef.current === url) return;
    try {
      const { protocol, hostname } = new URL(url);
      const isLocal = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
      if (protocol === 'http:' && !isLocal) {
        warnedUrlRef.current = url;
        showToast('Insecure HTTP connection — traffic is unencrypted');
      }
    } catch {}
  }, [serverContext.state.isConnected, serverContext.state.serverUrl, showToast]);

  // Plugin action handlers (need showToast above)
  const handleTogglePlugin = useCallback((id: string) => {
    setDisabledPlugins(prev => {
      const next = prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id];
      localStorage.setItem(DISABLED_PLUGINS_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const handleDeletePlugin = useCallback((id: string) => {
    // Check if it's a dynamic plugin (can be removed) or built-in (just disable)
    const isBuiltin = builtinPlugins.some(p => p.id === id);
    if (isBuiltin) {
      // Can't delete built-in plugins, just disable them
      setDisabledPlugins(prev => {
        const next = prev.includes(id) ? prev : [...prev, id];
        localStorage.setItem(DISABLED_PLUGINS_KEY, JSON.stringify(next));
        return next;
      });
      showToast('Built-in plugin disabled');
    } else {
      // Remove dynamic plugin
      removePlugin(id);
      setDynamicPlugins(getDynamicPlugins());
      showToast('Plugin removed');
    }
  }, [showToast]);

  const handleImportPlugin = useCallback(async (file: File) => {
    const result = await importPlugin(file);
    if (result.success && result.plugin) {
      setDynamicPlugins(getDynamicPlugins());
      showToast(`Installed: ${result.plugin.name}`);
    } else {
      showToast(result.error || 'Failed to import plugin');
    }
  }, [showToast]);

  const handleImportPluginFolder = useCallback(async (files: FileList) => {
    const result = await importPluginFolder(files);
    if (result.success && result.plugin) {
      setDynamicPlugins(getDynamicPlugins());
      showToast(`Installed: ${result.plugin.name}`);
    } else {
      showToast(result.error || 'Failed to import plugin folder');
    }
  }, [showToast]);

  const handleContextMenu = useCallback((e: React.MouseEvent, item: any, type: string) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, item, type });
  }, []);

  const navigate = useCallback((view: ViewState, context?: { artistId?: string; albumId?: string; playlistId?: string }) => {
    const currentScroll = viewContainerRef.current?.scrollTop ?? 0;
    const navIndex = navIndexRef.current;
    // Any navigation leaves search: the results overlay would otherwise stay
    // on top of the destination (and a click on the current tab must still close it).
    setSearchInput('');

    setActiveTab(currentTab => {
      // Don't push duplicate entries for static views
      if (currentTab === view && view !== 'Playlists' && view !== 'Artist' && view !== 'Album') {
        return currentTab;
      }

      setNavHistory(prev => {
        const updated = [...prev];
        // Save scroll position on the entry we're leaving
        if (updated[navIndex]) {
          updated[navIndex] = { ...updated[navIndex], scrollTop: currentScroll };
        }
        const newHistory = updated.slice(0, navIndex + 1);
        newHistory.push({
          view,
          artistId: context?.artistId,
          albumId: context?.albumId,
          playlistId: context?.playlistId,
          scrollTop: 0,
        });
        setNavIndex(newHistory.length - 1);
        return newHistory;
      });

      // Update selected IDs from context
      if (context) {
        if ('artistId' in context) setSelectedArtistId(context.artistId);
        if ('albumId' in context) setSelectedAlbumId(context.albumId);
        if ('playlistId' in context) setSelectedPlaylistId(context.playlistId);
      }

      // Scroll to top for the new page
      viewContainerRef.current?.scrollTo({ top: 0 });

      return view;
    });
  }, []);

  const goBack = useCallback(() => {
    setSearchInput('');
    if (navIndex > 0) {
      const currentScroll = viewContainerRef.current?.scrollTop ?? 0;
      const destination = navHistory[navIndex - 1];

      // Save current scroll position before leaving
      setNavHistory(prev => {
        const updated = [...prev];
        if (updated[navIndex]) {
          updated[navIndex] = { ...updated[navIndex], scrollTop: currentScroll };
        }
        return updated;
      });

      setNavIndex(navIndex - 1);
      setActiveTab(destination.view);
      setSelectedArtistId(destination.artistId);
      setSelectedAlbumId(destination.albumId);
      setSelectedPlaylistId(destination.playlistId);

      // Schedule scroll restoration after the view renders
      pendingScrollRef.current = destination.scrollTop;
    }
  }, [navIndex, navHistory]);

  const goForward = useCallback(() => {
    setSearchInput('');
    if (navIndex < navHistory.length - 1) {
      const currentScroll = viewContainerRef.current?.scrollTop ?? 0;
      const destination = navHistory[navIndex + 1];

      // Save current scroll position before leaving
      setNavHistory(prev => {
        const updated = [...prev];
        if (updated[navIndex]) {
          updated[navIndex] = { ...updated[navIndex], scrollTop: currentScroll };
        }
        return updated;
      });

      setNavIndex(navIndex + 1);
      setActiveTab(destination.view);
      setSelectedArtistId(destination.artistId);
      setSelectedAlbumId(destination.albumId);
      setSelectedPlaylistId(destination.playlistId);

      // Schedule scroll restoration after the view renders
      pendingScrollRef.current = destination.scrollTop;
    }
  }, [navIndex, navHistory]);

  // Context menu action handler
  const handleContextAction = useCallback(async (action: string, item: any, extra?: any) => {
    switch (action) {
      case 'Play Now':
        if (item.duration) { // It's a track
          playTrack(item);
        }
        break;
      case 'Add to Queue':
        if (item.duration) { // It's a track
          addToQueue(item);
          showToast(`Added to queue: ${item.title}`);
        } else {
          showToast(`Cannot add ${item.title || 'item'} to queue`);
        }
        break;
      case 'Love Track':
        if (item.id) {
          const isTrack = !!item.duration;
          const ok = await toggleStar(item.id, isTrack ? 'song' : 'album', item.liked || false);
          if (ok) showToast(item.liked ? `Removed from favorites` : `Added to favorites`);
          else showToast('Failed to update favorites');
        }
        break;
      case 'Add to Playlist':
        if (extra?.playlistId && item.id) {
          // GuteMusik playlists take tracks from either source.
          if (isLocalPlaylistId(extra.playlistId)) {
            try {
              const { added } = await addLocalTracks(extra.playlistId, [item]);
              showToast(added ? `Added to ${extra.playlistName || 'playlist'}` : `Already in ${extra.playlistName || 'playlist'}`);
            } catch {
              showToast('Failed to add to playlist');
            }
            break;
          }
          if (sourceOfId(item.id) === 'spotify') {
            showToast("Spotify tracks can't be added to Navidrome playlists");
            break;
          }
          if (isReadOnlyPlaylist(extra.playlistId)) {
            showToast('Spotify playlists are read-only');
            break;
          }
          try {
            await addToPlaylist(extra.playlistId, [item.id]);
            showToast(`Added to ${extra.playlistName || 'playlist'}`);
          } catch (e) {
            showToast(`Failed to add to playlist: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        break;
      case SAVE_ALBUM_ACTION:
      case UNSAVE_ALBUM_ACTION:
        await toggleAlbumSave(item, action === UNSAVE_ALBUM_ACTION, setAlbumSaved, showToast);
        break;
      case PIN_ACTION:
      case UNPIN_ACTION: {
        const kind = extra?.kind as PinKind | undefined;
        if (!kind || !item?.id) break;
        if (action === UNPIN_ACTION) {
          setHomeLayout(unpinItem(getHomeLayout(), kind, item.id));
          showToast('Unpinned from Home');
        } else {
          const pin = pinFromItem(item, kind);
          if (pin) { setHomeLayout(pinItem(getHomeLayout(), pin)); showToast('Pinned to Home'); }
        }
        break;
      }
      case RADIO_ACTION: {
        const seed = seedFromMenuItem(item, extra?.type ?? '');
        if (!seed) break;
        navigate(`Plugin:${RADIO_ID}` as ViewState);
        startRadio(seed).then(ok => { if (!ok) showToast('No station: nothing playable found'); });
        break;
      }
      case 'Download':
        navigate('Plugin:downloader' as ViewState);
        showToast(`Opening downloader...`);
        break;
      default:
        showToast(`${action}: ${item.title || 'Item'}`);
    }
  }, [playTrack, addToQueue, addToPlaylist, addLocalTracks, toggleStar, setAlbumSaved, isReadOnlyPlaylist, showToast, navigate]);

  // Keyboard Shortcuts (stable handler using refs)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).tagName === 'TEXTAREA') return;
      switch (e.code) {
        case 'Space':
          e.preventDefault();
          togglePlay();
          break;
        case 'ArrowRight':
          e.preventDefault();
          nextTrack();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          previousTrack();
          break;
        case 'BracketRight':
          e.preventDefault();
          setVolume(Math.min(1, volumeRef.current + 0.05));
          break;
        case 'BracketLeft':
          e.preventDefault();
          setVolume(Math.max(0, volumeRef.current - 0.05));
          break;
      }
      if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
      }
      if (e.key === 'Escape' && isPlayerExpandedRef.current) {
        setIsPlayerExpanded(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [togglePlay, nextTrack, previousTrack, toggleMute, setVolume]);

  // Scroll restoration after back/forward navigation
  useEffect(() => {
    if (pendingScrollRef.current !== null) {
      const scrollTo = pendingScrollRef.current;
      pendingScrollRef.current = null;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          viewContainerRef.current?.scrollTo({ top: scrollTo });
        });
      });
    }
  }, [activeTab, selectedArtistId, selectedAlbumId, selectedPlaylistId]);

  // Stable callbacks handed to the views. `navigate`, `playTrack`, `showToast`
  // and `handleContextMenu` are stable, so these never change identity and the
  // memoized views/cards below them are not re-rendered by App's own renders.
  const goAlbum = useCallback((id: string) => navigate('Album', { albumId: id }), [navigate]);
  const goArtist = useCallback((id: string) => navigate('Artist', { artistId: id }), [navigate]);
  const goPlugin = useCallback((id: string) => navigate(`Plugin:${id}` as ViewState), [navigate]);
  const goPlaylist = useCallback((id: string) => navigate('Playlists', { playlistId: id }), [navigate]);
  const goSettings = useCallback(() => navigate('Settings'), [navigate]);
  const goLibrary = useCallback(() => navigate('Library'), [navigate]);
  const onConnected = useCallback(() => { showToast('Connected'); navigate('Library'); }, [showToast, navigate]);
  const onPlayAlbum = useCallback((id: string) => {
    const album = albumsRef.current.find(a => a.id === id);
    showToast(`Playing: ${album?.title || 'Album'}`);
  }, [showToast]);
  const openAddMusic = useCallback((pl: Playlist) => setAddMusicPlaylist(pl), []);
  const addMusicTo = useCallback(async (tracks: Track[]) => {
    const pl = addMusicPlaylist;
    if (!pl) return;
    if (pl.local) await addLocalTracks(pl.id, tracks);
    else await addToPlaylist(pl.id, tracks.filter(t => sourceOfId(t.id) === 'navidrome').map(t => t.id));
  }, [addMusicPlaylist, addLocalTracks, addToPlaylist]);
  const createFromWizard = useCallback(async (name: string, desc: string, kind: NewPlaylistKind) => {
    try {
      const pl = kind === 'local' ? await createLocalPlaylist(name, desc) : await createPlaylist(name, desc);
      showToast(`Created playlist: ${pl.title}`);
      setShowWizard(false);
      navigate('Playlists', { playlistId: pl.id });
    } catch (e) {
      showToast(`Failed to create playlist: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [createLocalPlaylist, createPlaylist, showToast, navigate]);
  const noop = useCallback(() => {}, []);
  const builtinPluginIds = useMemo(() => builtinPlugins.map(p => p.id), []);
  // What every plugin scope (view, settings panel, service) gets for nav/toast/menus.
  const pluginHost: PluginHostCallbacks = useMemo(() => ({
    navigateToAlbum: goAlbum,
    navigateToArtist: goArtist,
    navigateToPlugin: goPlugin,
    toast: showToast,
    contextMenu: handleContextMenu,
    // An imported plugin that reuses a built-in id is not trusted as built-in.
    isBuiltin: (id: string) => builtinPluginIds.includes(id) && !dynamicPlugins.some(p => p.id === id),
  }), [goAlbum, goArtist, goPlugin, showToast, handleContextMenu, builtinPluginIds, dynamicPlugins]);
  const sidebarNavigate = useCallback((view: ViewState) =>
    navigate(view, view === 'Artist' ? { artistId: undefined } : view === 'Playlists' ? { playlistId: undefined } : undefined), [navigate]);
  const openWizard = useCallback(() => setShowWizard(true), []);
  const toggleSidebar = useCallback(() => setSidebarCollapsed(c => !c), []);
  const expandPlayer = useCallback(() => setIsPlayerExpanded(true), []);
  const collapsePlayer = useCallback(() => setIsPlayerExpanded(false), []);
  const closeContextMenu = useCallback(() => setContextMenu(null), []);
  const fsGoArtist = useCallback((id: string) => { navigate('Artist', { artistId: id }); setIsPlayerExpanded(false); }, [navigate]);

  // Render View Switcher
  const renderView = () => {
    // Show search results when search is active
    if (isSearchActive) {
      return <SearchView
          onPlayTrack={playTrack}
          onNavigateToAlbum={goAlbum}
          onNavigateToArtist={goArtist}
          onContextMenu={handleContextMenu}
      />;
    }

    switch (activeTab) {
      case 'Discover':
        return <DiscoverView
            onNavigateToAlbum={goAlbum}
            onNavigateToArtist={goArtist}
            onPlayTrack={playTrack}
            onNavigateToPlaylist={goPlaylist}
            onContextMenu={handleContextMenu}
            onOpenSettings={goSettings}
        />;
      case 'Library':
        return <LibraryView
            onPlayAlbum={onPlayAlbum}
            onNavigateToAlbum={goAlbum}
            onNavigateToArtist={goArtist}
            onContextMenu={handleContextMenu}
            onPlayTrack={playTrack}
            scrollContainer={viewContainerRef}
        />;
      case 'Playlists':
        return <PlaylistView
            playlistId={selectedPlaylistId}
            onSelectPlaylist={goPlaylist}
            onPlayTrack={playTrack}
            onNavigateToArtist={goArtist}
            onContextMenu={handleContextMenu}
            onToast={showToast}
            onOpenAddMusic={openAddMusic}
            scrollContainer={viewContainerRef}
        />;
      case 'Queue':
        return <QueueView
            onToast={showToast}
            onContextMenu={handleContextMenu}
            onNavigateToArtist={goArtist}
        />;
      case 'Artist':
        return <ArtistView
            artistId={selectedArtistId}
            onSelectArtist={goArtist}
            onSelectAlbum={goAlbum}
            onPlayTrack={playTrack}
            onContextMenu={handleContextMenu}
            onToast={showToast}
        />;
      case 'Album':
        return <AlbumView
            albumId={selectedAlbumId}
            onPlayTrack={playTrack}
            onNavigateToArtist={goArtist}
            onContextMenu={handleContextMenu}
            onToast={showToast}
        />;
      case 'Settings':
        return <ServerConfig
            onClose={goLibrary}
            onConnect={onConnected}
            plugins={plugins}
            disabledPlugins={disabledPlugins}
            builtinPluginIds={builtinPluginIds}
            onTogglePlugin={handleTogglePlugin}
            onDeletePlugin={handleDeletePlugin}
            onImportPlugin={handleImportPlugin}
            onImportPluginFolder={handleImportPluginFolder}
            onRunSetup={openSetup}
        />;
      default: {
        // Check for plugin views (Plugin:my-plugin-id)
        if (activeTab.startsWith('Plugin:')) {
          const pluginId = activeTab.slice('Plugin:'.length);
          const plugin = plugins.find(p => p.id === pluginId);
          if (plugin) {
            const PluginView = plugin.view;
            const isBuiltin = pluginHost.isBuiltin(pluginId);
            return (
              <PluginProvider pluginId={pluginId} permissions={plugin.permissions} isBuiltin={isBuiltin}>
                {/* Imported views also get the deprecated PluginViewProps. */}
                {isBuiltin ? <PluginView /> : <PluginViewHost view={PluginView} />}
              </PluginProvider>
            );
          }
        }
        return <LibraryView onPlayAlbum={noop} onNavigateToAlbum={noop} onNavigateToArtist={noop} onContextMenu={handleContextMenu} />;
      }
    }
  };

  return (
    <PluginHostCallbacksProvider value={pluginHost}>
    <div className="relative w-full h-screen bg-[#050505] text-white overflow-hidden font-sans selection:bg-white/20" onClick={() => { if (contextMenu) setContextMenu(null); }}>

      <PluginServices plugins={enabledPlugins} />
      <PlayLogger />

      {/* Overlays */}
      <Toast message={toastMessage} />
      <ContextMenu menu={contextMenu} localPlaylists={localPlaylists.playlists} serverPlaylists={playlists} onClose={closeContextMenu} onAction={handleContextAction} radio={radioEnabled} />
      {setupOpen && <SetupWizard onFinish={finishSetup} />}
      {showWizard && <NewPlaylistWizard
        canNavidrome={hasNavidrome}
        onClose={() => setShowWizard(false)}
        onCreate={createFromWizard}
      />}

      {addMusicPlaylist && (
        <AddMusicWizard
          playlist={addMusicPlaylist}
          onClose={() => setAddMusicPlaylist(null)}
          onToast={showToast}
          onAdd={addMusicTo}
        />
      )}

      {isPlayerExpanded && (
        <FullScreenPlayer
            onCollapse={collapsePlayer}
            onToast={showToast}
            onNavigateToArtist={fsGoArtist}
        />
      )}

      {/* Top drag region — spans the full window width for titlebar dragging */}
      <div data-tauri-drag-region className="absolute top-0 left-0 right-0 h-6 z-20" />

      <div className="relative z-10 flex h-full p-4 gap-6">
        <Sidebar activeTab={activeTab} onNavigate={sidebarNavigate} onNewPlaylist={openWizard} plugins={enabledPlugins} collapsed={sidebarCollapsed} onToggleCollapse={toggleSidebar} />

        <main className={`flex-1 h-full overflow-hidden relative rounded-3xl border border-white/5 bg-black/40 flex flex-col`}>
          {/* Subtle noise texture — scoped to main content only */}
          <div className="absolute inset-0 z-0 overflow-hidden pointer-events-none rounded-3xl">
             <div className="absolute inset-0 bg-noise opacity-[0.04]"></div>
          </div>
           {/* Header */}
           <div data-tauri-drag-region className="sticky top-0 z-40 px-8 py-6 flex justify-between items-center bg-gradient-to-b from-black/20 to-transparent">
             <div className="flex gap-4 items-center">
                <div className="flex gap-1 bg-black/20 rounded-full p-1 border border-white/5">
                    <button onClick={goBack} disabled={navIndex === 0} className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"><ArrowLeft size={16} weight="bold"/></button>
                    <button onClick={goForward} disabled={navIndex === navHistory.length - 1} className="w-8 h-8 flex items-center justify-center rounded-full hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"><ArrowRight size={16} weight="bold"/></button>
                </div>
             </div>

             <div className="relative group z-50">
                <ChromeIcon name="search" size={16} className="absolute left-3 top-1/2 -translate-y-1/2 opacity-40 group-focus-within:opacity-100 transition-opacity" />
                <input
                  type="text"
                  placeholder="Search..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  className="bg-white/5 border border-white/5 rounded-full py-2 pl-10 pr-10 text-sm w-64 text-white placeholder:text-white/30 focus:outline-none focus:bg-white/10 focus:border-white/20 transition-colors"
                />
                {searchInput && (
                  <button
                    onClick={() => setSearchInput('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-white/40 hover:text-white transition-colors"
                  >
                    <X size={14} weight="bold" />
                  </button>
                )}
             </div>
          </div>

          {/* View Container */}
          <div ref={viewContainerRef} className="flex-1 overflow-y-auto no-scrollbar px-10 pt-4">
            <ErrorBoundary>
              <div key={`${activeTab}:${selectedPlaylistId ?? ''}:${selectedArtistId ?? ''}:${selectedAlbumId ?? ''}`} className="animate-view-enter">
                {renderView()}
              </div>
            </ErrorBoundary>
          </div>
        </main>
      </div>

      {/* Player Capsule */}
      <PlayerCapsule
        onToast={showToast}
        onExpand={expandPlayer}
        onNavigateToArtist={goArtist}
        onNavigateToAlbum={goAlbum}
        sidebarWidth={sidebarCollapsed ? 68 : 256}
        className={`transition-[transform,opacity] duration-300 ${isPlayerExpanded ? 'translate-y-32 opacity-0' : 'translate-y-0 opacity-100'}`}
      />
    </div>
    </PluginHostCallbacksProvider>
  );
};

export default App;
