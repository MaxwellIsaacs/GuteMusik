import { describe, expect, it, vi } from 'vitest';
import { SubsonicAPI } from '../subsonic';
import { Album, Artist, Playlist, Track } from '../../types';
import { createSubsonicSource } from './subsonicSource';

const track = (id: string): Track => ({ id, title: id, artist: 'A', album: 'B', duration: '1:00', bitrate: '', format: '', liked: false });
const album = (id: string): Album => ({ id, title: id, artist: 'A', trackCount: 1, size: 'medium', cover: '' });
const artist = (id: string): Artist => ({ id, name: id, genre: '', albumCount: 1, cover: '', desc: '' });
const playlist = (id: string): Playlist => ({ id, title: id, cover: '', desc: '', count: 1 });

function fakeApi() {
  const raw = {
    albums: [album('al1')],
    track: track('t1'),
    artist: artist('ar1'),
    playlist: playlist('p1'),
  };
  const api = {
    getAlbums: vi.fn(async () => raw.albums),
    getAlbum: vi.fn(async () => ({ album: raw.albums[0], tracks: [raw.track] })),
    getArtists: vi.fn(async () => [raw.artist]),
    getArtist: vi.fn(async () => ({ artist: raw.artist, albums: raw.albums })),
    getPlaylists: vi.fn(async () => [raw.playlist]),
    getPlaylist: vi.fn(async () => ({ playlist: raw.playlist, tracks: [raw.track] })),
    getStarred: vi.fn(async () => ({ songs: [raw.track], albums: raw.albums })),
    search: vi.fn(async () => ({ songs: [raw.track], albums: raw.albums, artists: [raw.artist] })),
    star: vi.fn(async () => {}),
    unstar: vi.fn(async () => {}),
  };
  return { api, raw, source: createSubsonicSource(api as unknown as SubsonicAPI) };
}

describe('createSubsonicSource', () => {
  it('has id navidrome', () => {
    expect(fakeApi().source.id).toBe('navidrome');
  });

  it('loads albums alphabetically, 500 at a time, tagged navidrome', async () => {
    const { api, source } = fakeApi();
    const albums = await source.getAlbums();
    expect(api.getAlbums).toHaveBeenCalledWith('alphabeticalByName', 500);
    expect(albums.every(a => a.source === 'navidrome')).toBe(true);
  });

  it('tags every item of every result with source navidrome', async () => {
    const { source } = fakeApi();
    const all: { source?: string }[] = [
      ...(await source.getArtists()),
      ...(await source.getPlaylists()),
    ];
    const ad = await source.getAlbum('al1');
    all.push(ad.album, ...ad.tracks);
    const ar = await source.getArtist('ar1');
    all.push(ar.artist, ...ar.albums);
    const pd = await source.getPlaylist('p1');
    all.push(pd.playlist, ...pd.tracks);
    const st = await source.getStarred();
    all.push(...st.songs, ...st.albums);
    const sr = await source.search('q');
    all.push(...sr.songs, ...sr.albums, ...sr.artists);
    expect(all.length).toBeGreaterThan(10);
    for (const item of all) expect(item.source).toBe('navidrome');
  });

  it('does not mutate the API objects', async () => {
    const { raw, source } = fakeApi();
    await source.getAlbums();
    await source.getAlbum('al1');
    await source.search('q');
    expect(raw.albums[0].source).toBeUndefined();
    expect(raw.track.source).toBeUndefined();
    expect(raw.artist.source).toBeUndefined();
  });

  it('setStarred maps to star / unstar', async () => {
    const { api, source } = fakeApi();
    await source.setStarred('t1', 'song', true);
    expect(api.star).toHaveBeenCalledWith('t1', 'song');
    await source.setStarred('al1', 'album', false);
    expect(api.unstar).toHaveBeenCalledWith('al1', 'album');
  });
});
