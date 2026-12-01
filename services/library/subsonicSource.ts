import { SubsonicAPI } from '../subsonic';
import { Album, Artist, Playlist, Track } from '../../types';
import { LibrarySource } from './types';

const tagTrack = (t: Track): Track => ({ ...t, source: 'navidrome' });
const tagAlbum = (a: Album): Album => ({ ...a, source: 'navidrome' });
const tagArtist = (a: Artist): Artist => ({ ...a, source: 'navidrome' });
const tagPlaylist = (p: Playlist): Playlist => ({ ...p, source: 'navidrome' });

export function createSubsonicSource(api: SubsonicAPI): LibrarySource {
  return {
    id: 'navidrome',
    async getAlbums() {
      return (await api.getAlbums('alphabeticalByName', 500)).map(tagAlbum);
    },
    async getAlbum(id) {
      const r = await api.getAlbum(id);
      return { album: tagAlbum(r.album), tracks: r.tracks.map(tagTrack) };
    },
    async getArtists() {
      return (await api.getArtists()).map(tagArtist);
    },
    async getArtist(id) {
      const r = await api.getArtist(id);
      return { artist: tagArtist(r.artist), albums: r.albums.map(tagAlbum) };
    },
    async getPlaylists() {
      return (await api.getPlaylists()).map(tagPlaylist);
    },
    async getPlaylist(id) {
      const r = await api.getPlaylist(id);
      return { playlist: tagPlaylist(r.playlist), tracks: r.tracks.map(tagTrack) };
    },
    async getStarred() {
      const r = await api.getStarred();
      return { songs: r.songs.map(tagTrack), albums: r.albums.map(tagAlbum) };
    },
    async search(query) {
      const r = await api.search(query);
      return {
        songs: r.songs.map(tagTrack),
        albums: r.albums.map(tagAlbum),
        artists: r.artists.map(tagArtist),
      };
    },
    async setStarred(id, kind, starred) {
      if (starred) await api.star(id, kind);
      else await api.unstar(id, kind);
    },
  };
}
