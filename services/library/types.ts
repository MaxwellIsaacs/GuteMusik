import { Album, Artist, Playlist, Track, SourceId } from '../../types';

export interface SearchResults { songs: Track[]; albums: Album[]; artists: Artist[] }
export interface AlbumDetail { album: Album; tracks: Track[] }
export interface ArtistDetail { artist: Artist; albums: Album[] }
export interface PlaylistDetail { playlist: Playlist; tracks: Track[] }
export interface StarredItems { songs: Track[]; albums: Album[] }
export type StarKind = 'song' | 'album';

export interface LibrarySource {
  readonly id: SourceId;
  getAlbums(): Promise<Album[]>;          // saved/library albums
  getAlbum(id: string): Promise<AlbumDetail>;
  getArtists(): Promise<Artist[]>;        // library / followed artists
  getArtist(id: string): Promise<ArtistDetail>;
  getPlaylists(): Promise<Playlist[]>;
  getPlaylist(id: string): Promise<PlaylistDetail>;
  getStarred(): Promise<StarredItems>;    // liked songs + liked/saved albums
  search(query: string): Promise<SearchResults>;
  setStarred(id: string, kind: StarKind, starred: boolean): Promise<void>;
}

/** Calls the Rust `spotify_api` command. path is "/me/tracks?limit=50" or a full
 *  https://api.spotify.com/... `next` URL. Resolves to parsed JSON, or null for an
 *  empty body. Rejects with the Rust error string. */
export type SpotifyCall = (path: string, opts?: { method?: 'GET' | 'PUT' | 'DELETE'; body?: unknown }) => Promise<any>;
