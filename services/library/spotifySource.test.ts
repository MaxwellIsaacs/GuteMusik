import { describe, expect, it } from 'vitest';
import { PLACEHOLDER_COVER } from '../../utils/placeholders';
import { ARTIST_ALBUM_MAX_PAGES, createSpotifySource, MAX_PAGES, paginate, toAlbum, toArtist, toPlaylist, toTrack } from './spotifySource';
import { SpotifyCall } from './types';

import meTracks1 from './__fixtures__/spotify/me-tracks-1.json';
import meTracks2 from './__fixtures__/spotify/me-tracks-2.json';
import meAlbums from './__fixtures__/spotify/me-albums.json';
import meFollowing1 from './__fixtures__/spotify/me-following-1.json';
import meFollowing2 from './__fixtures__/spotify/me-following-2.json';
import mePlaylists from './__fixtures__/spotify/me-playlists.json';
import playlist from './__fixtures__/spotify/playlist.json';
import playlistItems1 from './__fixtures__/spotify/playlist-items-1.json';
import playlistItems2 from './__fixtures__/spotify/playlist-items-2.json';
import album from './__fixtures__/spotify/album.json';
import albumTracks2 from './__fixtures__/spotify/album-tracks-2.json';
import artist from './__fixtures__/spotify/artist.json';
import artistAlbums from './__fixtures__/spotify/artist-albums.json';
import artistAlbumsGroups from './__fixtures__/spotify/artist-albums-groups.json';
import search from './__fixtures__/spotify/search.json';

const API = 'https://api.spotify.com/v1';
const PL = '37i9dQZF1DXcBWIGoYBM5M';
const AL = '6N9PS4QXF1D0OWPk0Sxtb4';
const AR = '0gxyHStUsqpMadRV0Di1Qt';

const ROUTES: Record<string, unknown> = {
  '/me/tracks?limit=50': meTracks1,
  [`${API}/me/tracks?offset=50&limit=50`]: meTracks2,
  '/me/albums?limit=50': meAlbums,
  '/me/following?type=artist&limit=50': meFollowing1,
  [`${API}/me/following?type=artist&after=${AR}&limit=50`]: meFollowing2,
  '/me/playlists?limit=50': mePlaylists,
  [`/playlists/${PL}`]: playlist,
  [`/playlists/${PL}/items?limit=50`]: playlistItems1,
  [`${API}/playlists/${PL}/items?offset=50&limit=50`]: playlistItems2,
  [`/albums/${AL}`]: album,
  [`${API}/albums/${AL}/tracks?offset=2&limit=2`]: albumTracks2,
  [`/artists/${AR}`]: artist,
  [`/artists/${AR}/albums?include_groups=album,single,appears_on,compilation&limit=50`]: artistAlbums,
  '/search?q=rick%20astley&type=track,album,artist&limit=10': search,
};

interface Call { path: string; method: string }

/** Serves fixtures by path. `contains` answers true for URIs in `saved`; overrides win. */
function fakeCall(opts: {
  overrides?: Record<string, (path: string) => unknown>;
  saved?: Set<string>;
  containsFails?: boolean;
} = {}) {
  const calls: Call[] = [];
  const call: SpotifyCall = async (path, o) => {
    const method = o?.method ?? 'GET';
    calls.push({ path, method });
    if (opts.overrides?.[path]) return opts.overrides[path](path);
    if (method !== 'GET') return null;
    if (path.startsWith('/me/library/contains?uris=')) {
      if (opts.containsFails) throw 'Spotify API 500: server error';
      const uris = path.slice('/me/library/contains?uris='.length).split(',').map(decodeURIComponent);
      return uris.map(u => opts.saved?.has(u) ?? false);
    }
    if (path in ROUTES) return structuredClone(ROUTES[path]);
    throw `Spotify API 404: no fixture for ${path}`;
  };
  return { call, calls };
}

describe('mapping helpers', () => {
  it('toTrack maps names, URIs, duration, medium cover and source', () => {
    const t = toTrack(meTracks1.items[0]!.track);
    expect(t).toEqual({
      id: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
      title: 'Never Gonna Give You Up',
      artist: 'Rick Astley, Guest Singer',
      artistId: `spotify:artist:${AR}`,
      artists: [
        { name: 'Rick Astley', id: `spotify:artist:${AR}` },
        { name: 'Guest Singer', id: 'spotify:artist:6sFIWsNpZYqfjUpaCgueju' },
      ],
      album: 'Whenever You Need Somebody',
      albumId: `spotify:album:${AL}`,
      duration: '3:33',
      bitrate: '320',
      format: 'Spotify',
      liked: false,
      cover: 'https://i.scdn.co/image/medium-wyns',
      source: 'spotify',
    });
  });

  it('toTrack builds URIs from ids, pads seconds, falls back to the only image', () => {
    const t = toTrack(meTracks2.items[0]!.track!);
    expect(t.id).toBe('spotify:track:7GhIk7Il098yCjg4BQjzvb');
    expect(t.artistId).toBe('spotify:artist:1dfeR4HaWDbWqFHLkxsg1d');
    expect(t.albumId).toBe('spotify:album:1GbtB4zTqAsyfZEsm1RZfx');
    expect(t.duration).toBe('1:05');
    expect(t.cover).toBe('https://i.scdn.co/image/only-one');
  });

  it('toTrack takes album fields from ctx when the track has no album', () => {
    const t = toTrack(album.tracks.items[0], { album: 'Ctx Album', albumId: 'spotify:album:X', cover: 'c.jpg' });
    expect(t.album).toBe('Ctx Album');
    expect(t.albumId).toBe('spotify:album:X');
    expect(t.cover).toBe('c.jpg');
  });

  it('toAlbum maps year, track count, first artist, cover and placeholder', () => {
    expect(toAlbum(meAlbums.items[0]!.album)).toEqual({
      id: `spotify:album:${AL}`,
      title: 'Whenever You Need Somebody',
      artist: 'Rick Astley',
      artistId: `spotify:artist:${AR}`,
      year: '1987',
      trackCount: 10,
      size: 'medium',
      cover: 'https://i.scdn.co/image/large-wyns',
      source: 'spotify',
    });
    const bare = toAlbum(meAlbums.items[2]!.album);
    expect(bare.id).toBe('spotify:album:0noImageAlbum0000000000');
    expect(bare.year).toBe('2024');
    expect(bare.cover).toBe(PLACEHOLDER_COVER);
  });

  it('toArtist maps first genre, or empty when genres are absent', () => {
    expect(toArtist(meFollowing1.artists.items[0])).toEqual({
      id: `spotify:artist:${AR}`,
      name: 'Rick Astley',
      genre: 'dance pop',
      albumCount: 0,
      cover: 'https://i.scdn.co/image/rick-large',
      desc: '',
      source: 'spotify',
    });
    const faceless = toArtist(meFollowing2.artists.items[0]!);
    expect(faceless.genre).toBe('');
    expect(faceless.cover).toBe(PLACEHOLDER_COVER);
  });

  it('toPlaylist reads items.total, falls back to tracks.total, is read-only', () => {
    const [mine, old] = mePlaylists.items;
    expect(toPlaylist(mine!)).toEqual({
      id: `spotify:playlist:${PL}`,
      title: 'Mine',
      desc: 'My own mix',
      count: 12,
      cover: 'https://mosaic.scdn.co/640/mine',
      source: 'spotify',
      readOnly: true,
    });
    const o = toPlaylist(old!);
    expect(o.count).toBe(7);
    expect(o.id).toBe('spotify:playlist:1oldShapePlaylist00000');
    expect(o.cover).toBe(PLACEHOLDER_COVER);
    expect(toPlaylist({ id: 'x', name: 'n' }).count).toBe(0);
  });
});

describe('paginate', () => {
  it('stops after MAX_PAGES even if next never ends', async () => {
    let n = 0;
    const call: SpotifyCall = async () => ({ items: [{ n: n++ }], next: `${API}/loop?page=${n}` });
    const items = await paginate(call, '/loop');
    expect(items).toHaveLength(MAX_PAGES);
    expect(MAX_PAGES).toBe(40);
  });
});

describe('createSpotifySource', () => {
  it('has id spotify', () => {
    expect(createSpotifySource(fakeCall().call).id).toBe('spotify');
  });

  it('getStarred: liked songs across pages + saved albums, nulls skipped, all liked', async () => {
    const { call, calls } = fakeCall();
    const { songs, albums } = await createSpotifySource(call).getStarred();
    expect(songs.map(s => s.id)).toEqual([
      'spotify:track:4uLU6hMCjMI75M1A2tKUQC',
      'spotify:track:7GhIk7Il098yCjg4BQjzvb',
    ]);
    expect(songs.every(s => s.liked && s.source === 'spotify')).toBe(true);
    expect(albums.map(a => a.id)).toEqual([`spotify:album:${AL}`, 'spotify:album:0noImageAlbum0000000000']);
    expect(albums.every(a => a.liked)).toBe(true);
    expect(calls.map(c => c.path)).toContain(`${API}/me/tracks?offset=50&limit=50`);
  });

  it('getAlbums returns saved albums', async () => {
    const albums = await createSpotifySource(fakeCall().call).getAlbums();
    expect(albums).toHaveLength(2);
    expect(albums[0].source).toBe('spotify');
  });

  it('getArtists follows artists.next and skips nulls', async () => {
    const artists = await createSpotifySource(fakeCall().call).getArtists();
    expect(artists.map(a => a.name)).toEqual(['Rick Astley', 'Faceless']);
  });

  it('getPlaylists maps every non-null playlist', async () => {
    const pls = await createSpotifySource(fakeCall().call).getPlaylists();
    expect(pls.map(p => p.count)).toEqual([12, 7]);
    expect(pls.every(p => p.readOnly)).toBe(true);
  });

  it('getPlaylist pages /items, accepts item ?? track, skips null, local and non-track entries', async () => {
    const { call, calls } = fakeCall();
    const { playlist: p, tracks } = await createSpotifySource(call).getPlaylist(`spotify:playlist:${PL}`);
    expect(p.title).toBe('Mine');
    expect(p.itemsHidden).toBeUndefined();
    expect(tracks.map(t => t.title)).toEqual(['Never Gonna Give You Up', 'Legacy Key Track']);
    expect(calls.some(c => /\/playlists\/[^/]+\/tracks/.test(c.path))).toBe(false);
  });

  it('getPlaylist marks itemsHidden on a 403 for the items', async () => {
    const { call } = fakeCall({
      overrides: {
        [`/playlists/${PL}/items?limit=50`]: () => { throw 'Spotify API 403: Forbidden'; },
      },
    });
    const { playlist: p, tracks } = await createSpotifySource(call).getPlaylist(`spotify:playlist:${PL}`);
    expect(p.itemsHidden).toBe(true);
    expect(tracks).toEqual([]);
  });

  it('getPlaylist rethrows non-403 errors', async () => {
    const { call } = fakeCall({
      overrides: { [`/playlists/${PL}/items?limit=50`]: () => { throw new Error('Spotify API 500'); } },
    });
    await expect(createSpotifySource(call).getPlaylist(`spotify:playlist:${PL}`)).rejects.toThrow('500');
  });

  it('getAlbum pages tracks.next, fills album context, marks liked from contains', async () => {
    const saved = new Set([`spotify:album:${AL}`, 'spotify:track:2whenever00000000000002']);
    const { call } = fakeCall({ saved });
    const { album: a, tracks } = await createSpotifySource(call).getAlbum(`spotify:album:${AL}`);
    expect(a.liked).toBe(true);
    expect(a.year).toBe('1987');
    expect(tracks.map(t => t.title)).toEqual(['Never Gonna Give You Up', 'Whenever You Need Somebody', 'Together Forever']);
    expect(tracks.map(t => t.liked)).toEqual([false, true, false]);
    for (const t of tracks) {
      expect(t.album).toBe('Whenever You Need Somebody');
      expect(t.albumId).toBe(`spotify:album:${AL}`);
      expect(t.cover).toBe('https://i.scdn.co/image/medium-wyns');
    }
  });

  it('getAlbum leaves liked false when contains fails', async () => {
    const { call } = fakeCall({ containsFails: true });
    const { album: a, tracks } = await createSpotifySource(call).getAlbum(`spotify:album:${AL}`);
    expect(a.liked).toBe(false);
    expect(tracks.every(t => t.liked === false)).toBe(true);
  });

  it('getAlbum chunks contains at 40 URIs', async () => {
    const big = structuredClone(album) as any;
    big.tracks.next = null;
    big.tracks.items = Array.from({ length: 85 }, (_, i) => ({ ...album.tracks.items[0], id: `t${i}`, uri: `spotify:track:t${i}` }));
    const saved = new Set(['spotify:track:t84']);
    const { call, calls } = fakeCall({ saved, overrides: { [`/albums/${AL}`]: () => big } });
    const { tracks } = await createSpotifySource(call).getAlbum(AL);
    const sizes = calls
      .filter(c => c.path.startsWith('/me/library/contains?uris='))
      .map(c => c.path.split('=')[1].split(',').length);
    expect(sizes).toEqual([40, 40, 6]); // album + 85 tracks = 86 URIs
    expect(tracks[84].liked).toBe(true);
    expect(tracks[0].liked).toBe(false);
  });

  it('getArtist returns artist + albums (no top-tracks call)', async () => {
    const { call, calls } = fakeCall();
    const { artist: ar, albums } = await createSpotifySource(call).getArtist(`spotify:artist:${AR}`);
    expect(ar.name).toBe('Rick Astley');
    expect(albums.map(a => a.title)).toEqual(['Whenever You Need Somebody', 'Never Gonna Give You Up (Single)']);
    expect(calls.some(c => c.path.includes('top-tracks'))).toBe(false);
  });

  it('getArtist tags each release kind from album_group / album_type', async () => {
    const path = `/artists/${AR}/albums?include_groups=album,single,appears_on,compilation&limit=50`;
    const { call } = fakeCall({ overrides: { [path]: () => structuredClone(artistAlbumsGroups) } });
    const { albums } = await createSpotifySource(call).getArtist(`spotify:artist:${AR}`);
    expect(albums.map(a => [a.title, a.releaseType])).toEqual([
      ['Whenever You Need Somebody', 'album'],
      ['Never Gonna Give You Up', 'single'],
      ['Live EP', 'ep'],
      ['Greatest Hits', 'compilation'],
      ["Now That's What I Call Music 10", 'appears_on'],
    ]);
  });

  it('getArtist stops after ARTIST_ALBUM_MAX_PAGES pages of releases', async () => {
    const page = (i: number) => ({ items: [{ ...artistAlbumsGroups.items[0], id: `p${i}`, uri: `spotify:album:p${i}` }], next: `next-${i + 1}` });
    const first = `/artists/${AR}/albums?include_groups=album,single,appears_on,compilation&limit=50`;
    const overrides: Record<string, () => unknown> = { [first]: () => page(0) };
    for (let i = 1; i < 20; i++) overrides[`next-${i}`] = () => page(i);
    const { call, calls } = fakeCall({ overrides });
    const { albums } = await createSpotifySource(call).getArtist(`spotify:artist:${AR}`);
    expect(albums).toHaveLength(ARTIST_ALBUM_MAX_PAGES);
    expect(calls.filter(c => c.path === first || c.path.startsWith('next-'))).toHaveLength(ARTIST_ALBUM_MAX_PAGES);
  });

  it('search encodes the query, asks for all three types with limit 10', async () => {
    const { call, calls } = fakeCall();
    const r = await createSpotifySource(call).search('rick astley');
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe('/search?q=rick%20astley&type=track,album,artist&limit=10');
    expect(r.songs.map(s => s.id)).toEqual(['spotify:track:4uLU6hMCjMI75M1A2tKUQC']);
    expect(r.albums[0].cover).toBe(PLACEHOLDER_COVER);
    expect(r.artists[0].name).toBe('Rick Astley');
  });

  it('search with an empty query makes no call', async () => {
    const { call, calls } = fakeCall();
    expect(await createSpotifySource(call).search('  ')).toEqual({ songs: [], albums: [], artists: [] });
    expect(calls).toHaveLength(0);
  });

  it('setStarred PUTs / DELETEs /me/library with the encoded URI', async () => {
    const { call, calls } = fakeCall();
    const src = createSpotifySource(call);
    await src.setStarred('spotify:track:abc', 'song', true);
    await src.setStarred(`spotify:album:${AL}`, 'album', false);
    expect(calls).toEqual([
      { path: '/me/library?uris=spotify%3Atrack%3Aabc', method: 'PUT' },
      { path: `/me/library?uris=spotify%3Aalbum%3A${AL}`, method: 'DELETE' },
    ]);
  });
});
