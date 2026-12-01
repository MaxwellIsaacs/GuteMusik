import React, { useState, useCallback, useEffect, useRef } from 'react';
import { usePluginAPI } from '../../context/PluginContext';

// ── Spotify config ────────────────────────────────────────────────────────
const SPOTIFY_CLIENT_ID = '2c36fc9b2c3f4e45ae9002e2e72c9ec2';
const SCOPES = 'user-library-read user-read-private';
const AUTH_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const API = 'https://api.spotify.com/v1';

// Redirect URI: use the GitHub Pages exporter page as the OAuth target,
// then we'll use a popup flow to capture the token.
const REDIRECT_URI = 'https://maxwellisaacs.github.io/GuteMusik/spotify-export/oauth-callback.html';

// ── Types ─────────────────────────────────────────────────────────────────

interface SpotifyAlbum {
  artist: string;
  album: string;
  year: string;
  genre: string;
  tracks: string[];
  image: string | null;
  source: 'album' | 'track';
}

interface SpotifyUser {
  display_name: string;
  id: string;
  images: { url: string }[];
}

type ViewState = 'idle' | 'authenticating' | 'fetching' | 'loaded';

// ── PKCE helpers ──────────────────────────────────────────────────────────

function generateRandomString(length: number): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~';
  const arr = new Uint8Array(length);
  crypto.getRandomValues(arr);
  return Array.from(arr, b => chars[b % chars.length]).join('');
}

async function sha256(plain: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(plain));
}

function base64urlencode(buf: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

// ── Spotify API helpers ───────────────────────────────────────────────────

async function apiFetch(url: string, token: string) {
  const resp = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!resp.ok) throw new Error(`Spotify API ${resp.status}: ${resp.statusText}`);
  return resp.json();
}

async function fetchAllPages<T>(
  url: string,
  token: string,
  extractor: (data: any) => T[],
  onProgress?: (count: number) => void
): Promise<T[]> {
  let items: T[] = [];
  let next: string | null = url;
  while (next) {
    const data = await apiFetch(next, token);
    items.push(...extractor(data));
    onProgress?.(items.length);
    next = data.next;
  }
  return items;
}

// ── Components ────────────────────────────────────────────────────────────

const Spinner: React.FC<{ className?: string }> = ({ className = 'w-5 h-5' }) => (
  <span className={`${className} border-2 border-white/20 border-t-emerald-400 rounded-full animate-spin inline-block`} />
);

export const SpotifyExportView: React.FC = () => {
  const api = usePluginAPI();
  const { invoke } = api.ipc;
  const onToast = api.ui.toast;

  // ── State ─────────────────────────────────────────────────────────────
  const [viewState, setViewState] = useState<ViewState>('idle');
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [user, setUser] = useState<SpotifyUser | null>(null);
  const [albums, setAlbums] = useState<SpotifyAlbum[]>([]);
  const [excluded, setExcluded] = useState<Set<number>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [progressText, setProgressText] = useState('');
  const [progressPct, setProgressPct] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [justSubmitted, setJustSubmitted] = useState(false);
  const popupRef = useRef<Window | null>(null);

  // ── OAuth popup flow ──────────────────────────────────────────────────
  const startAuth = useCallback(async () => {
    setViewState('authenticating');

    const verifier = generateRandomString(64);
    const challenge = base64urlencode(await sha256(verifier));

    const params = new URLSearchParams({
      client_id: SPOTIFY_CLIENT_ID,
      response_type: 'code',
      redirect_uri: REDIRECT_URI,
      scope: SCOPES,
      code_challenge_method: 'S256',
      code_challenge: challenge,
    });

    // Open popup for Spotify login
    const popup = window.open(
      `${AUTH_URL}?${params}`,
      'spotify-auth',
      'width=500,height=700,menubar=no,toolbar=no'
    );
    popupRef.current = popup;

    // Listen for the callback message from the popup
    const handler = async (event: MessageEvent) => {
      if (event.data?.type !== 'spotify-oauth-callback') return;
      window.removeEventListener('message', handler);

      const code = event.data.code;
      if (!code) {
        onToast('Spotify login failed');
        setViewState('idle');
        return;
      }

      // Exchange code for token
      try {
        const body = new URLSearchParams({
          client_id: SPOTIFY_CLIENT_ID,
          grant_type: 'authorization_code',
          code,
          redirect_uri: REDIRECT_URI,
          code_verifier: verifier,
        });

        const resp = await fetch(TOKEN_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        });

        if (!resp.ok) throw new Error('Token exchange failed');
        const data = await resp.json();
        setAccessToken(data.access_token);
      } catch (e: any) {
        onToast(`Auth error: ${e.message}`);
        setViewState('idle');
      }
    };

    window.addEventListener('message', handler);
  }, [onToast]);

  // ── Fetch library once we have a token ────────────────────────────────
  useEffect(() => {
    if (!accessToken) return;

    const fetchLibrary = async () => {
      setViewState('fetching');

      try {
        // Profile
        setProgressText('Fetching profile...');
        setProgressPct(5);
        const profile = await apiFetch(`${API}/me`, accessToken);
        setUser(profile);

        // Saved albums
        setProgressText('Fetching saved albums...');
        setProgressPct(10);
        const savedAlbums = await fetchAllPages<any>(
          `${API}/me/albums?limit=50`,
          accessToken,
          data => data.items.map((item: any) => item.album),
          count => {
            setProgressText(`Fetched ${count} saved albums...`);
            setProgressPct(10 + Math.min(30, (count / 100) * 30));
          }
        );

        // Liked tracks
        setProgressText('Fetching liked tracks...');
        setProgressPct(45);
        const likedTracks = await fetchAllPages<any>(
          `${API}/me/tracks?limit=50`,
          accessToken,
          data => data.items.map((item: any) => item.track),
          count => {
            setProgressText(`Fetched ${count} liked tracks...`);
            setProgressPct(45 + Math.min(25, (count / 200) * 25));
          }
        );

        // Build album map
        setProgressText('Processing library...');
        setProgressPct(75);

        const albumMap = new Map<string, SpotifyAlbum & { artistId: string | null }>();

        for (const album of savedAlbums) {
          const key = `${album.artists[0]?.name}:::${album.name}`;
          if (!albumMap.has(key)) {
            albumMap.set(key, {
              artist: album.artists[0]?.name || 'Unknown',
              album: album.name,
              year: (album.release_date || '').slice(0, 4),
              genre: '',
              tracks: album.tracks?.items?.map((t: any) => t.name) || [],
              image: album.images?.[1]?.url || album.images?.[0]?.url || null,
              source: 'album',
              artistId: album.artists[0]?.id || null,
            });
          }
        }

        for (const track of likedTracks) {
          const album = track.album;
          if (!album) continue;
          const key = `${album.artists[0]?.name}:::${album.name}`;
          if (albumMap.has(key)) {
            const entry = albumMap.get(key)!;
            if (!entry.tracks.includes(track.name)) {
              entry.tracks.push(track.name);
            }
          } else {
            albumMap.set(key, {
              artist: album.artists[0]?.name || 'Unknown',
              album: album.name,
              year: (album.release_date || '').slice(0, 4),
              genre: '',
              tracks: [track.name],
              image: album.images?.[1]?.url || album.images?.[0]?.url || null,
              source: 'track',
              artistId: album.artists[0]?.id || null,
            });
          }
        }

        // Fetch artist genres
        setProgressText('Fetching genres...');
        setProgressPct(80);
        const artistIds = [...new Set([...albumMap.values()].map(a => a.artistId).filter(Boolean))] as string[];
        const artistGenres = new Map<string, string>();

        for (let i = 0; i < artistIds.length; i += 50) {
          const batch = artistIds.slice(i, i + 50);
          try {
            const data = await apiFetch(`${API}/artists?ids=${batch.join(',')}`, accessToken);
            for (const artist of data.artists) {
              if (artist?.genres?.length) {
                artistGenres.set(
                  artist.id,
                  artist.genres[0].replace(/\b\w/g, (c: string) => c.toUpperCase())
                );
              }
            }
          } catch (_) {}
          setProgressPct(80 + (i / artistIds.length) * 15);
        }

        for (const entry of albumMap.values()) {
          if (entry.artistId && artistGenres.has(entry.artistId)) {
            entry.genre = artistGenres.get(entry.artistId)!;
          }
        }

        const sorted = [...albumMap.values()].sort((a, b) =>
          a.artist.localeCompare(b.artist) || a.album.localeCompare(b.album)
        );

        setAlbums(sorted);
        setExcluded(new Set());
        setProgressPct(100);
        setViewState('loaded');
        onToast(`Loaded ${sorted.length} albums from Spotify`);
      } catch (e: any) {
        onToast(`Failed to fetch library: ${e.message}`);
        setViewState('idle');
        setAccessToken(null);
      }
    };

    fetchLibrary();
  }, [accessToken, onToast]);

  // ── Selection helpers ─────────────────────────────────────────────────
  const toggleExclude = useCallback((index: number) => {
    setExcluded(prev => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  const selectAll = useCallback(() => setExcluded(new Set()), []);
  const deselectAll = useCallback(() => {
    setExcluded(new Set(albums.map((_, i) => i)));
  }, [albums]);

  // ── Filter ────────────────────────────────────────────────────────────
  const filteredAlbums = albums.map((album, index) => ({ album, index })).filter(({ album }) => {
    if (!searchQuery) return true;
    const q = searchQuery.toLowerCase();
    return album.artist.toLowerCase().includes(q) || album.album.toLowerCase().includes(q);
  });

  const selectedCount = albums.length - excluded.size;
  const filteredSelectedCount = filteredAlbums.filter(({ index }) => !excluded.has(index)).length;

  // ── Download ──────────────────────────────────────────────────────────
  const handleDownload = useCallback(async () => {
    const toDownload = albums
      .map((album, index) => ({ album, index }))
      .filter(({ index }) => !excluded.has(index))
      .map(({ album }) => ({
        artist: album.artist,
        album: album.album,
        year: album.year,
        genre: album.genre || 'Rock',
        tracks: album.tracks.length > 0 ? album.tracks : null,
        prefer_clean: false,
      }));

    if (toDownload.length === 0) {
      onToast('No albums selected');
      return;
    }

    try {
      setDownloading(true);
      await invoke('downloader_start', { albums: toDownload });
      onToast(`Queued ${toDownload.length} album${toDownload.length > 1 ? 's' : ''} for download`);
      setJustSubmitted(true);
      setTimeout(() => setJustSubmitted(false), 2000);
    } catch (e: any) {
      onToast(`Download failed: ${e}`);
    }
  }, [albums, excluded, invoke, onToast]);

  const handleAllComplete = useCallback(async () => {
    try {
      await api.library.refreshAlbums();
      await api.library.refreshArtists();
    } catch (_) {}
    onToast('All downloads complete!');
    setDownloading(false);
  }, [api.library, onToast]);

  // ── Logout ────────────────────────────────────────────────────────────
  const handleLogout = useCallback(() => {
    setAccessToken(null);
    setUser(null);
    setAlbums([]);
    setExcluded(new Set());
    setViewState('idle');
  }, []);

  // ── Toggle filtered selection ─────────────────────────────────────────
  const toggleFilteredSelection = useCallback(() => {
    const filteredIndices = filteredAlbums.map(({ index }) => index);
    const allFilteredExcluded = filteredIndices.every(i => excluded.has(i));

    setExcluded(prev => {
      const next = new Set(prev);
      if (allFilteredExcluded) {
        // Select all filtered
        filteredIndices.forEach(i => next.delete(i));
      } else {
        // Deselect all filtered
        filteredIndices.forEach(i => next.add(i));
      }
      return next;
    });
  }, [filteredAlbums, excluded]);

  // ── Export JSON ───────────────────────────────────────────────────────
  const exportJson = useCallback(() => {
    const data = albums
      .filter((_, i) => !excluded.has(i))
      .map(a => ({
        artist: a.artist,
        album: a.album,
        year: a.year,
        genre: a.genre,
        tracks: a.tracks,
      }));

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `spotify-library-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    onToast(`Exported ${data.length} albums`);
  }, [albums, excluded, onToast]);

  // ── Render ────────────────────────────────────────────────────────────
  return (
    <div className="flex-1 overflow-y-auto p-6 space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <svg width={28} height={28} viewBox="0 0 24 24" fill="#1DB954">
            <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.42 1.56-.299.421-1.02.599-1.559.3z"/>
          </svg>
          <h1 className="text-xl font-semibold">Spotify Import</h1>
        </div>
        {user && (
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2 bg-white/5 border border-white/10 rounded-full px-3 py-1.5">
              {user.images?.[0]?.url && (
                <img src={user.images[0].url} alt="" className="w-5 h-5 rounded-full" />
              )}
              <span className="text-sm text-white/70">{user.display_name || user.id}</span>
            </div>
            <button
              onClick={handleLogout}
              className="text-xs text-white/40 hover:text-white/70 transition-colors"
            >
              Logout
            </button>
          </div>
        )}
      </div>

      {/* ── Idle: Login ──────────────────────────────────────────────── */}
      {viewState === 'idle' && (
        <div className="flex flex-col items-center justify-center py-24 space-y-6">
          <div className="w-16 h-16 rounded-full bg-[#1DB954]/10 flex items-center justify-center">
            <svg width={32} height={32} viewBox="0 0 24 24" fill="#1DB954">
              <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.42 1.56-.299.421-1.02.599-1.559.3z"/>
            </svg>
          </div>
          <div className="text-center space-y-2">
            <h2 className="text-lg font-medium">Connect Spotify</h2>
            <p className="text-sm text-white/50 max-w-sm">
              Sign in to import your saved albums and liked tracks. Select what you want, then download it all.
            </p>
          </div>
          <button
            onClick={startAuth}
            className="flex items-center gap-2 bg-[#1DB954] hover:bg-[#22d35e] text-black font-semibold px-6 py-2.5 rounded-full transition-all hover:shadow-lg hover:shadow-[#1DB954]/20"
          >
            <svg width={20} height={20} viewBox="0 0 24 24" fill="black">
              <path d="M12 0C5.4 0 0 5.4 0 12s5.4 12 12 12 12-5.4 12-12S18.66 0 12 0zm5.521 17.34c-.24.359-.66.48-1.021.24-2.82-1.74-6.36-2.101-10.561-1.141-.418.122-.779-.179-.899-.539-.12-.421.18-.78.54-.9 4.56-1.021 8.52-.6 11.64 1.32.42.18.479.659.301 1.02zm1.44-3.3c-.301.42-.841.6-1.262.3-3.239-1.98-8.159-2.58-11.939-1.38-.479.12-1.02-.12-1.14-.6-.12-.48.12-1.021.6-1.141C9.6 9.9 15 10.561 18.72 12.84c.361.181.54.78.241 1.2zm.12-3.36C15.24 8.4 8.82 8.16 5.16 9.301c-.6.179-1.2-.181-1.38-.721-.18-.601.18-1.2.72-1.381 4.26-1.26 11.28-1.02 15.721 1.621.539.3.719 1.02.42 1.56-.299.421-1.02.599-1.559.3z"/>
            </svg>
            Login with Spotify
          </button>
        </div>
      )}

      {/* ── Authenticating ───────────────────────────────────────────── */}
      {viewState === 'authenticating' && (
        <div className="flex flex-col items-center justify-center py-24 space-y-4">
          <Spinner className="w-8 h-8" />
          <p className="text-sm text-white/50">Waiting for Spotify login...</p>
          <button
            onClick={() => setViewState('idle')}
            className="text-xs text-white/30 hover:text-white/60 transition-colors"
          >
            Cancel
          </button>
        </div>
      )}

      {/* ── Fetching library ─────────────────────────────────────────── */}
      {viewState === 'fetching' && (
        <div className="flex flex-col items-center justify-center py-24 space-y-4">
          <div className="relative w-24 h-24">
            <svg className="w-24 h-24 -rotate-90" viewBox="0 0 120 120">
              <circle cx="60" cy="60" r="54" fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="4" />
              <circle
                cx="60" cy="60" r="54"
                fill="none"
                stroke="#1DB954"
                strokeWidth="4"
                strokeLinecap="round"
                strokeDasharray={2 * Math.PI * 54}
                strokeDashoffset={2 * Math.PI * 54 * (1 - progressPct / 100)}
                className="transition-all duration-300"
              />
            </svg>
            <div className="absolute inset-0 flex items-center justify-center">
              <span className="text-lg font-mono font-medium">{Math.round(progressPct)}%</span>
            </div>
          </div>
          <p className="text-sm text-white/50">{progressText}</p>
        </div>
      )}

      {/* ── Loaded: album list ───────────────────────────────────────── */}
      {viewState === 'loaded' && (
        <>
          {/* Toolbar */}
          <div className="flex items-center justify-between flex-wrap gap-3 pb-3 border-b border-white/5">
            <div className="flex items-center gap-3">
              <span className="text-sm font-mono text-[#1DB954] bg-[#1DB954]/10 px-2.5 py-1 rounded">
                {selectedCount}/{albums.length} selected
              </span>
              <button onClick={selectAll} className="text-xs text-white/40 hover:text-white/70 transition-colors">
                Select all
              </button>
              <button onClick={deselectAll} className="text-xs text-white/40 hover:text-white/70 transition-colors">
                Deselect all
              </button>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={exportJson}
                disabled={selectedCount === 0}
                className="flex items-center gap-1.5 text-xs px-3 py-1.5 bg-white/5 border border-white/10 rounded-lg hover:bg-white/10 transition-colors disabled:opacity-30"
              >
                <svg viewBox="0 0 20 20" fill="currentColor" className="w-3.5 h-3.5">
                  <path d="M3 17a1 1 0 011-1h12a1 1 0 110 2H4a1 1 0 01-1-1zm3.293-7.707a1 1 0 011.414 0L9 10.586V3a1 1 0 112 0v7.586l1.293-1.293a1 1 0 111.414 1.414l-3 3a1 1 0 01-1.414 0l-3-3a1 1 0 010-1.414z"/>
                </svg>
                Export JSON
              </button>
              <button
                onClick={handleDownload}
                disabled={selectedCount === 0 || downloading}
                className="flex items-center gap-1.5 text-sm font-medium px-4 py-1.5 bg-[#1DB954] text-black rounded-lg hover:bg-[#22d35e] transition-all disabled:opacity-30 disabled:hover:bg-[#1DB954]"
              >
                {downloading ? (
                  <>
                    <Spinner className="w-3.5 h-3.5 !border-black/20 !border-t-black/60" />
                    Downloading...
                  </>
                ) : justSubmitted ? (
                  <>
                    <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                      <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/>
                    </svg>
                    Queued!
                  </>
                ) : (
                  <>Download {selectedCount} album{selectedCount !== 1 ? 's' : ''}</>
                )}
              </button>
            </div>
          </div>

          {/* Search */}
          <div className="relative">
            <svg viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-white/30">
              <path fillRule="evenodd" d="M8 4a4 4 0 100 8 4 4 0 000-8zM2 8a6 6 0 1110.89 3.476l4.817 4.817a1 1 0 01-1.414 1.414l-4.816-4.816A6 6 0 012 8z" clipRule="evenodd"/>
            </svg>
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Filter by artist or album..."
              className="w-full bg-white/5 border border-white/10 rounded-lg pl-10 pr-4 py-2.5 text-sm placeholder:text-white/25 focus:border-[#1DB954]/40 focus:outline-none transition-colors"
            />
            {searchQuery && (
              <button
                onClick={toggleFilteredSelection}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-xs text-white/40 hover:text-white/70 transition-colors"
              >
                Toggle filtered ({filteredSelectedCount}/{filteredAlbums.length})
              </button>
            )}
          </div>

          {/* Album list */}
          <div className="border border-white/5 rounded-lg overflow-hidden">
            {/* Header row */}
            <div className="grid grid-cols-[40px_48px_1fr_100px_80px_50px] items-center gap-0 px-4 h-9 bg-white/[0.02] border-b border-white/5 text-[11px] font-medium text-white/30 uppercase tracking-wider">
              <span></span>
              <span></span>
              <span>Title / Artist</span>
              <span>Year</span>
              <span>Genre</span>
              <span className="text-right">Tracks</span>
            </div>

            {/* Album rows */}
            <div className="max-h-[calc(100vh-340px)] overflow-y-auto">
              {filteredAlbums.map(({ album, index }) => {
                const isExcluded = excluded.has(index);
                return (
                  <div
                    key={`${album.artist}-${album.album}-${index}`}
                    onClick={() => toggleExclude(index)}
                    className={`grid grid-cols-[40px_48px_1fr_100px_80px_50px] items-center gap-0 px-4 h-14 border-b border-white/[0.03] cursor-pointer transition-colors ${
                      isExcluded
                        ? 'opacity-35 hover:opacity-50'
                        : 'hover:bg-white/[0.03]'
                    }`}
                  >
                    {/* Checkbox */}
                    <div className="flex items-center justify-center">
                      <div className={`w-4 h-4 rounded border flex items-center justify-center transition-all ${
                        isExcluded
                          ? 'border-white/20 bg-transparent'
                          : 'border-[#1DB954] bg-[#1DB954]'
                      }`}>
                        {!isExcluded && (
                          <svg viewBox="0 0 20 20" fill="black" className="w-3 h-3">
                            <path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd"/>
                          </svg>
                        )}
                      </div>
                    </div>

                    {/* Art */}
                    <div className="w-9 h-9 rounded bg-white/5 overflow-hidden flex-shrink-0">
                      {album.image ? (
                        <img src={album.image} alt="" className="w-full h-full object-cover" loading="lazy" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <svg viewBox="0 0 24 24" fill="currentColor" className="w-4 h-4 text-white/20">
                            <path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55C7.79 13 6 14.79 6 17s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/>
                          </svg>
                        </div>
                      )}
                    </div>

                    {/* Info */}
                    <div className="min-w-0 px-3">
                      <div className="text-sm font-medium truncate">{album.album}</div>
                      <div className="text-xs text-white/40 truncate">{album.artist}</div>
                    </div>

                    {/* Year */}
                    <span className="text-xs font-mono text-white/30">{album.year || '-'}</span>

                    {/* Genre */}
                    <span className="text-xs text-white/30 truncate">{album.genre || '-'}</span>

                    {/* Track count */}
                    <span className="text-xs font-mono text-white/30 text-right">{album.tracks.length}</span>
                  </div>
                );
              })}

              {filteredAlbums.length === 0 && (
                <div className="py-12 text-center text-sm text-white/30">
                  {searchQuery ? 'No albums match your filter' : 'No albums found'}
                </div>
              )}
            </div>
          </div>

          {/* Download status hint */}
          {downloading && (
            <div className="mt-4 p-4 bg-[#1DB954]/5 border border-[#1DB954]/20 rounded-lg text-sm text-white/60">
              Downloads queued — check the <span className="text-[#1DB954] font-medium">Downloader</span> plugin for progress.
            </div>
          )}
        </>
      )}
    </div>
  );
};
