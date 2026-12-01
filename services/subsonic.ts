import { Album, Track, Playlist, Artist, ArtistCredit, ReleaseType } from '../types';
import { openSubsonicReleaseType } from './library/releaseType';

export interface ServerConfig {
  url: string;
  username: string;
  password: string;
}

// Calculate album display size based on track count
function getAlbumSize(trackCount: number): Album['size'] {
  if (trackCount >= 20) return 'xl';      // Double albums, compilations
  if (trackCount >= 14) return 'large';   // Extended albums
  if (trackCount >= 8) return 'medium';   // Standard albums
  return 'small';                          // EPs, singles
}

/** OpenSubsonic per-song artist credits (`artists: [{id, name}]`), as a spreadable field. */
export function songArtists(song: any): { artists?: ArtistCredit[] } {
  if (!Array.isArray(song?.artists)) return {};
  const artists: ArtistCredit[] = song.artists
    .filter((a: any) => a && typeof a.name === 'string' && a.name)
    .map((a: any) => (typeof a.id === 'string' && a.id ? { name: a.name, id: a.id } : { name: a.name }));
  return artists.length ? { artists } : {};
}

/**
 * Release kind of an album in `artistId`'s getArtist list. Appears On: the album's
 * album artists (OpenSubsonic `artists`, else `artistId`) do not include this
 * artist. Otherwise OpenSubsonic `releaseTypes` / `isCompilation`; undefined when
 * the server reports neither (the artist page then guesses from track count).
 */
export function navidromeReleaseType(album: any, artistId: string): ReleaseType | undefined {
  const albumArtistIds: string[] = Array.isArray(album.artists)
    ? album.artists.map((a: any) => a?.id).filter((id: unknown): id is string => typeof id === 'string')
    : typeof album.artistId === 'string' ? [album.artistId] : [];
  if (albumArtistIds.length > 0 && !albumArtistIds.includes(artistId)) return 'appears_on';
  return openSubsonicReleaseType(album.releaseTypes, album.isCompilation);
}

/** A Navidrome song with its play stats (search3 / getAlbum fields kept that the list mappers drop). */
export interface SongStat {
  track: Track;
  albumId: string;
  playCount: number;
  /** ISO timestamp of the last play, when the server reports one. */
  played?: string;
  created?: string;
}

/** A Navidrome album with its play stats (getAlbumList2). */
export interface AlbumStat {
  album: Album;
  playCount: number;
  played?: string;
  /** ISO timestamp when the album was added to the server. */
  created?: string;
}

interface SubsonicResponse<T> {
  'subsonic-response': {
    status: 'ok' | 'failed';
    version: string;
    type: string;
    serverVersion: string;
    openSubsonic: boolean;
    error?: { code: number; message: string };
  } & T;
}

// Hex-encode a password for Subsonic `enc:` authentication
function hexEncode(s: string): string {
  return s.split('').map(c => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
}

/** Song ids per playlist write request (keeps GET URLs well under server limits). */
const SONG_CHUNK = 150;

export class SubsonicAPI {
  private config: ServerConfig;
  private clientName = 'Lumina';
  private apiVersion = '1.16.1';

  constructor(config: ServerConfig) {
    this.config = config;
  }

  /** Array values become repeated keys (`songId=a&songId=b`), which is what Subsonic expects. */
  private buildUrl(endpoint: string, params: Record<string, string | string[]> = {}): string {
    const url = new URL(`${this.config.url}/rest/${endpoint}`);

    url.searchParams.set('u', this.config.username);
    url.searchParams.set('p', `enc:${hexEncode(this.config.password)}`);
    url.searchParams.set('v', this.apiVersion);
    url.searchParams.set('c', this.clientName);
    url.searchParams.set('f', 'json');

    Object.entries(params).forEach(([key, value]) => {
      if (Array.isArray(value)) value.forEach(v => url.searchParams.append(key, v));
      else url.searchParams.set(key, value);
    });

    return url.toString();
  }

  private async request<T>(endpoint: string, params: Record<string, string | string[]> = {}, retries = 3): Promise<T> {
    let lastError: Error | null = null;

    for (let attempt = 0; attempt < retries; attempt++) {
      try {
        const url = this.buildUrl(endpoint, params);
        const response = await fetch(url);

        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const data: SubsonicResponse<T> = await response.json();

        if (data['subsonic-response'].status === 'failed') {
          throw new Error(data['subsonic-response'].error?.message || 'Unknown error');
        }

        return data['subsonic-response'] as T;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        // Don't retry on client errors (4xx) or API errors
        if (lastError.message.startsWith('HTTP 4')) break;
        if (attempt < retries - 1) {
          await new Promise(resolve => setTimeout(resolve, Math.pow(2, attempt) * 500));
        }
      }
    }

    throw lastError || new Error('Request failed');
  }

  async ping(): Promise<boolean> {
    try {
      await this.request('ping');
      return true;
    } catch (error) {
      console.error('Ping failed:', error);
      return false;
    }
  }

  async getAlbums(type: 'newest' | 'random' | 'alphabeticalByName' | 'starred' = 'newest', size = 500): Promise<Album[]> {
    const allAlbums: Album[] = [];
    let offset = 0;

    while (true) {
      const data = await this.request<{ albumList2: { album?: any[] } }>('getAlbumList2', {
        type,
        size: size.toString(),
        offset: offset.toString(),
      });

      const albums = data.albumList2?.album || [];
      if (albums.length === 0) break;

      allAlbums.push(...albums.map((album: any) => this.toListAlbum(album)));

      if (albums.length < size) break;
      offset += size;
    }

    return allAlbums;
  }

  /** One page of getAlbumList2 (no paging): the bounded lists Discover shows. */
  async getAlbumList(
    type: 'newest' | 'recent' | 'frequent' | 'random' | 'highest',
    size: number,
  ): Promise<Album[]> {
    const data = await this.request<{ albumList2: { album?: any[] } }>('getAlbumList2', {
      type,
      size: size.toString(),
    });
    return (data.albumList2?.album || []).map((album: any) => this.toListAlbum(album));
  }

  private toListAlbum(album: any): Album {
    return {
      id: album.id,
      title: album.name || album.title || 'Unknown Album',
      artist: album.artist || 'Unknown Artist',
      artistId: album.artistId,
      year: album.year?.toString(),
      trackCount: album.songCount || 0,

      size: getAlbumSize(album.songCount || 0),
      cover: this.getCoverArtUrl(album.coverArt || album.id),
    };
  }

  async getAlbum(id: string): Promise<{ album: Album; tracks: Track[] }> {
    const data = await this.request<{ album: any }>('getAlbum', { id });
    const album = data.album;

    const tracks: Track[] = (album.song || []).map((song: any) => ({
      id: song.id,
      title: song.title || 'Unknown Track',
      artist: song.artist || album.artist || 'Unknown Artist',
      ...songArtists(song),
      artistId: song.artistId || album.artistId,
      album: album.name || 'Unknown Album',
      albumId: song.albumId || album.id,
      duration: this.formatDuration(song.duration),
      bitrate: song.bitRate ? `${song.bitRate} kbps` : 'Unknown',
      format: song.suffix?.toUpperCase() || 'Unknown',
      liked: song.starred !== undefined,
      cover: this.getCoverArtUrl(song.coverArt || album.coverArt || album.id),
    }));

    return {
      album: {
        id: album.id,
        title: album.name || 'Unknown Album',
        artist: album.artist || 'Unknown Artist',
        artistId: album.artistId,
        year: album.year?.toString(),
        trackCount: album.songCount || tracks.length,

        size: getAlbumSize(album.songCount || tracks.length),
        cover: this.getCoverArtUrl(album.coverArt || album.id),
        liked: album.starred !== undefined,
      },
      tracks,
    };
  }

  async getArtists(): Promise<Artist[]> {
    const data = await this.request<{ artists: { index?: any[] } }>('getArtists');
    const indexes = data.artists?.index || [];

    const artists: Artist[] = [];
    for (const index of indexes) {
      const indexArtists = index.artist || [];
      for (const artist of indexArtists) {
        artists.push({
          id: artist.id,
          name: artist.name || 'Unknown Artist',
          genre: '', // Not provided in basic artist list
          albumCount: artist.albumCount || 0,
          cover: this.getCoverArtUrl(artist.coverArt || artist.id),
          desc: '', // Would need separate API call for bio
        });
      }
    }

    return artists;
  }

  async getArtist(id: string): Promise<{ artist: Artist; albums: Album[] }> {
    const data = await this.request<{ artist: any }>('getArtist', { id });
    const artist = data.artist;

    const albums: Album[] = (artist.album || []).map((album: any) => {
      const releaseType = navidromeReleaseType(album, artist.id);
      return {
        id: album.id,
        title: album.name || 'Unknown Album',
        artist: artist.name || 'Unknown Artist',
        artistId: artist.id,
        year: album.year?.toString(),
        trackCount: album.songCount || 0,
        format: 'FLAC' as const,
        size: getAlbumSize(album.songCount || 0),
        cover: this.getCoverArtUrl(album.coverArt || album.id),
        ...(releaseType ? { releaseType } : {}),
      };
    });

    return {
      artist: {
        id: artist.id,
        name: artist.name || 'Unknown Artist',
        genre: '',
        albumCount: artist.albumCount || albums.length,
        cover: this.getCoverArtUrl(artist.coverArt || artist.id),
        desc: '',
      },
      albums,
    };
  }

  async getPlaylists(): Promise<Playlist[]> {
    const data = await this.request<{ playlists: { playlist?: any[] } }>('getPlaylists');
    const playlists = data.playlists?.playlist || [];

    return playlists.map((playlist: any) => ({
      id: playlist.id,
      title: playlist.name || 'Unknown Playlist',
      cover: this.getCoverArtUrl(playlist.coverArt || playlist.id),
      desc: playlist.comment || '',
      count: playlist.songCount || 0,
    }));
  }

  async getPlaylist(id: string): Promise<{ playlist: Playlist; tracks: Track[] }> {
    const data = await this.request<{ playlist: any }>('getPlaylist', { id });
    const playlist = data.playlist;

    const tracks: Track[] = (playlist.entry || []).map((song: any) => ({
      id: song.id,
      title: song.title || 'Unknown Track',
      artist: song.artist || 'Unknown Artist',
      ...songArtists(song),
      artistId: song.artistId,
      album: song.album || 'Unknown Album',
      albumId: song.albumId,
      duration: this.formatDuration(song.duration),
      bitrate: song.bitRate ? `${song.bitRate} kbps` : 'Unknown',
      format: song.suffix?.toUpperCase() || 'Unknown',
      liked: song.starred !== undefined,
      cover: this.getCoverArtUrl(song.coverArt || song.id),
    }));

    return {
      playlist: {
        id: playlist.id,
        title: playlist.name || 'Unknown Playlist',
        cover: this.getCoverArtUrl(playlist.coverArt || playlist.id),
        desc: playlist.comment || '',
        count: playlist.songCount || tracks.length,
      },
      tracks,
    };
  }

  async updatePlaylist(id: string, name?: string, comment?: string): Promise<void> {
    const params: Record<string, string> = { playlistId: id };
    if (name) params.name = name;
    // An empty comment is sent so a description can be cleared.
    if (comment !== undefined) params.comment = comment;
    await this.request('updatePlaylist', params);
  }

  async getRandomSongs(size = 20): Promise<Track[]> {
    const data = await this.request<{ randomSongs: { song?: any[] } }>('getRandomSongs', {
      size: size.toString(),
    });

    const songs = data.randomSongs?.song || [];

    return songs.map((song: any) => ({
      id: song.id,
      title: song.title || 'Unknown Track',
      artist: song.artist || 'Unknown Artist',
      ...songArtists(song),
      artistId: song.artistId,
      album: song.album || 'Unknown Album',
      albumId: song.albumId,
      duration: this.formatDuration(song.duration),
      bitrate: song.bitRate ? `${song.bitRate} kbps` : 'Unknown',
      format: song.suffix?.toUpperCase() || 'Unknown',
      liked: song.starred !== undefined,
      cover: this.getCoverArtUrl(song.coverArt || song.id),
    }));
  }

  /**
   * getTopSongs (Subsonic 1.13): the artist's most popular songs in this
   * library. Navidrome ranks them by Last.fm and returns none without an agent
   * configured. One attempt only: it is optional page decoration.
   */
  async getTopSongs(artistName: string, count = 10): Promise<Track[]> {
    const data = await this.request<{ topSongs?: { song?: any[] } }>('getTopSongs', {
      artist: artistName,
      count: count.toString(),
    }, 1);

    const songs = data.topSongs?.song || [];

    return songs.map((song: any) => ({
      id: song.id,
      title: song.title || 'Unknown Track',
      artist: song.artist || 'Unknown Artist',
      ...songArtists(song),
      artistId: song.artistId,
      album: song.album || 'Unknown Album',
      albumId: song.albumId,
      duration: this.formatDuration(song.duration),
      bitrate: song.bitRate ? `${song.bitRate} kbps` : 'Unknown',
      format: song.suffix?.toUpperCase() || 'Unknown',
      liked: song.starred !== undefined,
      cover: this.getCoverArtUrl(song.coverArt || song.id),
    }));
  }

  async star(id: string, type: 'song' | 'album' | 'artist' = 'song'): Promise<void> {
    const params: Record<string, string> = {};
    if (type === 'album') {
      params.albumId = id;
    } else if (type === 'artist') {
      params.artistId = id;
    } else {
      params.id = id;
    }
    await this.request('star', params);
  }

  async unstar(id: string, type: 'song' | 'album' | 'artist' = 'song'): Promise<void> {
    const params: Record<string, string> = {};
    if (type === 'album') {
      params.albumId = id;
    } else if (type === 'artist') {
      params.artistId = id;
    } else {
      params.id = id;
    }
    await this.request('unstar', params);
  }

  async getStarred(): Promise<{ songs: Track[]; albums: Album[] }> {
    const data = await this.request<{ starred2: { song?: any[]; album?: any[] } }>('getStarred2');
    const starred = data.starred2 || {};

    const songs: Track[] = (starred.song || []).map((song: any) => this.toStarredSong(song));

    const albums: Album[] = (starred.album || []).map((album: any) => ({
      id: album.id,
      title: album.name || album.title || 'Unknown Album',
      artist: album.artist || 'Unknown Artist',
      artistId: album.artistId,
      year: album.year?.toString(),
      trackCount: album.songCount || 0,
      format: 'FLAC' as const,
      size: getAlbumSize(album.songCount || 0),
      cover: this.getCoverArtUrl(album.coverArt || album.id),
    }));

    return { songs, albums };
  }

  /** Starred songs with the time they were starred (getStarred2's `starred`, ISO 8601), for "recently liked". */
  async getStarredSongsDated(): Promise<{ track: Track; at: string }[]> {
    const data = await this.request<{ starred2: { song?: any[] } }>('getStarred2');
    return (data.starred2?.song || []).map((song: any) => ({
      track: this.toStarredSong(song),
      at: typeof song.starred === 'string' ? song.starred : '',
    }));
  }

  private toStarredSong(song: any): Track {
    return {
      id: song.id,
      title: song.title || 'Unknown Track',
      artist: song.artist || 'Unknown Artist',
      ...songArtists(song),
      artistId: song.artistId,
      album: song.album || 'Unknown Album',
      albumId: song.albumId,
      duration: this.formatDuration(song.duration),
      bitrate: song.bitRate ? `${song.bitRate} kbps` : 'Unknown',
      format: song.suffix?.toUpperCase() || 'Unknown',
      liked: true,
      cover: this.getCoverArtUrl(song.coverArt || song.id),
    };
  }

  getCoverArtUrl(id: string, size = 300): string {
    return this.buildUrl('getCoverArt', { id, size: size.toString() });
  }

  getStreamUrl(id: string): string {
    return this.buildUrl('stream', { id });
  }

  async createPlaylist(name: string): Promise<Playlist> {
    const data = await this.request<{ playlist: any }>('createPlaylist', { name });
    const pl = data.playlist;
    return {
      id: pl.id,
      title: pl.name || name,
      cover: this.getCoverArtUrl(pl.coverArt || pl.id),
      desc: pl.comment || '',
      count: pl.songCount || 0,
    };
  }

  async deletePlaylist(id: string): Promise<void> {
    await this.request('deletePlaylist', { id });
  }

  // Subsonic takes repeated songIdToAdd / songIndexToRemove / songId keys, not
  // bracket notation (`songIndexToRemove[0]` was silently ignored by Navidrome).
  // Writes are not retried: a timed-out add that did land would add twice.
  async addToPlaylist(playlistId: string, songIds: string[]): Promise<void> {
    for (let i = 0; i < songIds.length; i += SONG_CHUNK) {
      await this.request('updatePlaylist', { playlistId, songIdToAdd: songIds.slice(i, i + SONG_CHUNK) }, 1);
    }
  }

  async removeFromPlaylist(playlistId: string, songIndexes: number[]): Promise<void> {
    await this.request('updatePlaylist', { playlistId, songIndexToRemove: songIndexes.map(String) }, 1);
  }

  /**
   * Creates a playlist with exactly `songIds`, or (with `playlistId`) replaces an
   * existing playlist's songs. Long lists go in chunks so the URL stays short.
   */
  async savePlaylistSongs(name: string, songIds: string[], playlistId?: string): Promise<Playlist> {
    const first = songIds.slice(0, SONG_CHUNK);
    const params: Record<string, string | string[]> = playlistId ? { playlistId, songId: first } : { name, songId: first };
    const data = await this.request<{ playlist?: any }>('createPlaylist', params, 1);
    const pl = data.playlist ?? { id: playlistId, name };
    const id: string = pl.id ?? playlistId;
    if (!id) throw new Error('Navidrome did not return the playlist');
    if (playlistId && name) await this.request('updatePlaylist', { playlistId: id, name }, 1);
    await this.addToPlaylist(id, songIds.slice(SONG_CHUNK));
    return {
      id,
      title: pl.name || name,
      cover: this.getCoverArtUrl(pl.coverArt || id),
      desc: pl.comment || '',
      count: songIds.length,
      source: 'navidrome',
    };
  }

  async getLyrics(artist: string, title: string): Promise<string | null> {
    try {
      const data = await this.request<{ lyrics?: { value?: string } }>('getLyrics', {
        artist,
        title,
      });
      return data.lyrics?.value || null;
    } catch (error) {
      console.error('Failed to fetch lyrics:', error);
      return null;
    }
  }

  async search(query: string): Promise<{ songs: Track[]; albums: Album[]; artists: Artist[] }> {
    if (!query.trim()) {
      return { songs: [], albums: [], artists: [] };
    }

    const data = await this.request<{
      searchResult3: {
        song?: any[];
        album?: any[];
        artist?: any[];
      };
    }>('search3', {
      query,
      songCount: '20',
      albumCount: '10',
      artistCount: '10',
    });

    const result = data.searchResult3 || {};

    const songs: Track[] = (result.song || []).map((song: any) => ({
      id: song.id,
      title: song.title || 'Unknown Track',
      artist: song.artist || 'Unknown Artist',
      ...songArtists(song),
      artistId: song.artistId,
      album: song.album || 'Unknown Album',
      albumId: song.albumId,
      duration: this.formatDuration(song.duration),
      bitrate: song.bitRate ? `${song.bitRate} kbps` : 'Unknown',
      format: song.suffix?.toUpperCase() || 'Unknown',
      liked: song.starred !== undefined,
      cover: this.getCoverArtUrl(song.coverArt || song.id),
    }));

    const albums: Album[] = (result.album || []).map((album: any) => ({
      id: album.id,
      title: album.name || album.title || 'Unknown Album',
      artist: album.artist || 'Unknown Artist',
      artistId: album.artistId,
      year: album.year?.toString(),
      trackCount: album.songCount || 0,
      format: 'FLAC' as const,
      size: getAlbumSize(album.songCount || 0),
      cover: this.getCoverArtUrl(album.coverArt || album.id),
    }));

    const artists: Artist[] = (result.artist || []).map((artist: any) => ({
      id: artist.id,
      name: artist.name || 'Unknown Artist',
      genre: '',
      albumCount: artist.albumCount || 0,
      cover: this.getCoverArtUrl(artist.coverArt || artist.id),
      desc: '',
    }));

    return { songs, albums, artists };
  }

  // ─── Play stats (read-only) ─────────────────────────────────

  private songStat(song: any): SongStat {
    return {
      track: {
        id: song.id,
        title: song.title || 'Unknown Track',
        artist: song.artist || 'Unknown Artist',
        ...songArtists(song),
        artistId: song.artistId,
        album: song.album || 'Unknown Album',
        albumId: song.albumId,
        duration: this.formatDuration(song.duration),
        bitrate: song.bitRate ? `${song.bitRate} kbps` : 'Unknown',
        format: song.suffix?.toUpperCase() || 'Unknown',
        liked: song.starred !== undefined,
        cover: this.getCoverArtUrl(song.coverArt || song.albumId || song.id),
        source: 'navidrome',
      },
      albumId: song.albumId || '',
      playCount: typeof song.playCount === 'number' ? song.playCount : 0,
      played: typeof song.played === 'string' ? song.played : undefined,
      created: typeof song.created === 'string' ? song.created : undefined,
    };
  }

  /** Every album with playCount / played / created (getAlbumList2, paged). */
  async getAlbumStats(pageSize = 500): Promise<AlbumStat[]> {
    const out: AlbumStat[] = [];
    for (let offset = 0; ; offset += pageSize) {
      const data = await this.request<{ albumList2: { album?: any[] } }>('getAlbumList2', {
        type: 'alphabeticalByName', size: String(pageSize), offset: String(offset),
      });
      const page = data.albumList2?.album || [];
      for (const a of page) {
        const releaseType = openSubsonicReleaseType(a.releaseTypes, a.isCompilation);
        out.push({
          album: { ...this.toListAlbum(a), source: 'navidrome', ...(releaseType ? { releaseType } : {}) },
          playCount: typeof a.playCount === 'number' ? a.playCount : 0,
          played: typeof a.played === 'string' ? a.played : undefined,
          created: typeof a.created === 'string' ? a.created : undefined,
        });
      }
      if (page.length < pageSize) break;
    }
    return out;
  }

  /**
   * Every song with its play count, via Navidrome's empty-query search3 (pages of
   * `pageSize`, capped at `max`). Servers that do not answer an empty query return [].
   */
  async getAllSongStats(pageSize = 500, max = 20000): Promise<SongStat[]> {
    const out: SongStat[] = [];
    for (let offset = 0; offset < max; offset += pageSize) {
      const data = await this.request<{ searchResult3: { song?: any[] } }>('search3', {
        query: '', artistCount: '0', albumCount: '0', songCount: String(pageSize), songOffset: String(offset),
      });
      const page = data.searchResult3?.song || [];
      out.push(...page.map((s: any) => this.songStat(s)));
      if (page.length < pageSize) break;
    }
    return out;
  }

  /** One album's songs with play stats (getAlbum). */
  async getAlbumSongStats(id: string): Promise<SongStat[]> {
    const data = await this.request<{ album: any }>('getAlbum', { id });
    const album = data.album || {};
    return (album.song || []).map((s: any) => this.songStat({
      ...s,
      album: s.album || album.name,
      albumId: s.albumId || album.id,
      artist: s.artist || album.artist,
      artistId: s.artistId || album.artistId,
      coverArt: s.coverArt || album.coverArt,
    }));
  }

  private formatDuration(seconds?: number): string {
    if (!seconds) return '0:00';
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  }
}
