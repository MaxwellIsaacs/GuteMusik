// End to end through the real sources: createSpotifySource (fake SpotifyCall
// serving JSON) + createSubsonicSource (fake SubsonicAPI), orchestrated by
// library.ts and merged by merge.ts, the same way LibraryContext does it.
import { describe, expect, it, vi } from 'vitest';
import { SubsonicAPI } from '../subsonic';
import { Album, Artist, Track } from '../../types';
import { combineSearch, getArtistDetail, routeSource, Sources, sourcesLabel } from './library';
import { albumKey, primaryArtist } from './normalize';
import { mergeAlbums, mergeArtists } from './merge';
import { createSubsonicSource } from './subsonicSource';
import { createSpotifySource } from './spotifySource';
import { SpotifyCall } from './types';

import spotifyRoutes from './__fixtures__/integration/spotify-routes.json';

// ─── Fakes ────────────────────────────────────────────────────

const ROUTES = spotifyRoutes as Record<string, unknown>;

function fakeSpotify(opts: { searchFails?: boolean } = {}) {
  const calls: { path: string; method: string }[] = [];
  const call: SpotifyCall = async (path, o) => {
    const method = o?.method ?? 'GET';
    calls.push({ path, method });
    if (method !== 'GET') return null;
    if (path.startsWith('/me/library/contains?uris=')) {
      return path.slice('/me/library/contains?uris='.length).split(',').map(() => false);
    }
    if (path.startsWith('/search') && opts.searchFails) throw 'Spotify API 500: server error';
    if (path in ROUTES) return ROUTES[path];
    throw `Spotify API 404: no fixture for ${path}`;
  };
  return { calls, source: createSpotifySource(call) };
}

const ndTrack = (id: string, title: string, artist: string, album: string): Track =>
  ({ id, title, artist, album, duration: '3:00', bitrate: '320', format: 'flac', liked: false });
const ndAlbum = (id: string, title: string, artist: string, artistId?: string): Album =>
  ({ id, title, artist, artistId, trackCount: 10, size: 'medium', cover: '' });
const ndArtist = (id: string, name: string): Artist =>
  ({ id, name, genre: '', albumCount: 2, cover: '', desc: '' });

const ND = {
  wyns: ndAlbum('nd-al-1', 'Whenever You Need Somebody', 'Rick Astley', 'nd-ar-1'),
  bridge: ndAlbum('nd-al-2', 'Bridge Over Troubled Water', 'Simon and Garfunkel', 'nd-ar-2'),
  holdMe: ndAlbum('nd-al-3', 'Hold Me in Your Arms', 'Rick Astley', 'nd-ar-1'),
  rick: ndArtist('nd-ar-1', 'Rick Astley'),
  never: ndTrack('nd-tr-1', 'Never Gonna Give You Up', 'Rick Astley', 'Whenever You Need Somebody'),
};

function fakeNavidrome(opts: { searchFails?: boolean } = {}) {
  const api = {
    getAlbums: vi.fn(async () => [ND.wyns, ND.bridge, ND.holdMe]),
    getAlbum: vi.fn(async () => ({ album: ND.wyns, tracks: [ND.never] })),
    getArtists: vi.fn(async () => [ND.rick]),
    getArtist: vi.fn(async () => ({ artist: ND.rick, albums: [ND.wyns, ND.holdMe] })),
    getPlaylists: vi.fn(async () => []),
    getPlaylist: vi.fn(async () => { throw new Error('no playlist'); }),
    getStarred: vi.fn(async () => ({ songs: [ND.never], albums: [ND.wyns] })),
    search: vi.fn(async () => {
      if (opts.searchFails) throw new Error('Navidrome unreachable');
      return { songs: [ND.never], albums: [ND.wyns], artists: [ND.rick] };
    }),
    star: vi.fn(async () => {}),
    unstar: vi.fn(async () => {}),
  };
  return { api, source: createSubsonicSource(api as unknown as SubsonicAPI) };
}

/** What LibraryContext holds once both lists have loaded. */
async function mergedLists(sources: Sources) {
  const [ndAlbums, spAlbums, ndArtists, spArtists] = await Promise.all([
    sources.navidrome?.getAlbums() ?? [],
    sources.spotify?.getAlbums() ?? [],
    sources.navidrome?.getArtists() ?? [],
    sources.spotify?.getArtists() ?? [],
  ]);
  return { albums: mergeAlbums(ndAlbums, spAlbums), artists: mergeArtists(ndArtists, spArtists) };
}

// ─── Both sources ─────────────────────────────────────────────

describe('unified library, both sources', () => {
  it('an album in both sources appears once: the Navidrome copy, with a Spotify alternate', async () => {
    const sources: Sources = { navidrome: fakeNavidrome().source, spotify: fakeSpotify().source };
    const { albums } = await mergedLists(sources);
    const wyns = albums.filter(a => /whenever you need somebody/i.test(a.title));
    expect(wyns).toHaveLength(1);
    expect(wyns[0]).toMatchObject({ id: 'nd-al-1', source: 'navidrome' });
    expect(wyns[0].alternates).toEqual([{ source: 'spotify', id: 'spotify:album:SPAL1' }]);
  });

  it('"Simon & Garfunkel" on Spotify merges with "Simon and Garfunkel" on Navidrome', async () => {
    const sources: Sources = { navidrome: fakeNavidrome().source, spotify: fakeSpotify().source };
    const { albums } = await mergedLists(sources);
    const bridge = albums.filter(a => a.title === 'Bridge Over Troubled Water');
    expect(bridge).toHaveLength(1);
    expect(bridge[0]).toMatchObject({ id: 'nd-al-2', alternates: [{ source: 'spotify', id: 'spotify:album:SPAL2' }] });
  });

  it('a Spotify-only album appears with source spotify', async () => {
    const sources: Sources = { navidrome: fakeNavidrome().source, spotify: fakeSpotify().source };
    const { albums } = await mergedLists(sources);
    expect(albums.map(a => a.id)).toEqual(['nd-al-1', 'nd-al-2', 'nd-al-3', 'spotify:album:SPAL3']);
    expect(albums[3]).toMatchObject({ title: 'Beautiful Life', source: 'spotify', liked: true });
    expect(albums[3].alternates).toBeUndefined();
  });

  it('every item carries its source', async () => {
    const sources: Sources = { navidrome: fakeNavidrome().source, spotify: fakeSpotify().source };
    const { albums, artists } = await mergedLists(sources);
    for (const x of [...albums, ...artists]) {
      expect(x.source).toBe(x.id.startsWith('spotify:') ? 'spotify' : 'navidrome');
    }
  });

  it("a merged artist's detail lists albums from both sources, deduplicated", async () => {
    const sources: Sources = { navidrome: fakeNavidrome().source, spotify: fakeSpotify().source };
    const { artists } = await mergedLists(sources);
    const rick = artists.find(a => a.name === 'Rick Astley')!;
    expect(rick).toMatchObject({ id: 'nd-ar-1', alternates: [{ source: 'spotify', id: 'spotify:artist:SPAR1' }] });

    const detail = await getArtistDetail(rick.id, sources, artists);
    expect(detail.artist).toMatchObject({ id: 'nd-ar-1', source: 'navidrome' });
    expect(detail.albums.map(a => a.id)).toEqual(['nd-al-1', 'nd-al-3', 'spotify:album:SPAL3']);
    expect(detail.albums[0].alternates).toEqual([{ source: 'spotify', id: 'spotify:album:SPAL1' }]);
  });

  it('detail getters route by id prefix', async () => {
    const nd = fakeNavidrome();
    const sources: Sources = { navidrome: nd.source, spotify: fakeSpotify().source };
    const sp = await routeSource('spotify:album:SPAL3', sources).getAlbum('spotify:album:SPAL3');
    expect(sp.album).toMatchObject({ id: 'spotify:album:SPAL3', source: 'spotify' });
    expect(sp.tracks.map(t => t.id)).toEqual(['spotify:track:SPTR3']);
    expect(nd.api.getAlbum).not.toHaveBeenCalled();

    const local = await routeSource('nd-al-1', sources).getAlbum('nd-al-1');
    expect(local.album).toMatchObject({ id: 'nd-al-1', source: 'navidrome' });
    expect(nd.api.getAlbum).toHaveBeenCalledWith('nd-al-1');
  });

  it('search merges both sources: shared items once (Navidrome), Spotify-only items appended', async () => {
    const sources: Sources = { navidrome: fakeNavidrome().source, spotify: fakeSpotify().source };
    const r = await combineSearch('rick', sources);
    expect(r.songs.map(s => s.id)).toEqual(['nd-tr-1', 'spotify:track:SPTR2']);
    expect(r.albums.map(a => a.id)).toEqual(['nd-al-1']);
    expect(r.albums[0].alternates).toEqual([{ source: 'spotify', id: 'spotify:album:SPAL1' }]);
    expect(r.artists.map(a => a.id)).toEqual(['nd-ar-1']);
  });

  it('search survives Spotify rejecting', async () => {
    const sources: Sources = { navidrome: fakeNavidrome().source, spotify: fakeSpotify({ searchFails: true }).source };
    const r = await combineSearch('rick', sources);
    expect(r.songs.map(s => s.id)).toEqual(['nd-tr-1']);
    expect(r.albums.map(a => a.id)).toEqual(['nd-al-1']);
  });

  it('search survives Navidrome rejecting', async () => {
    const sources: Sources = { navidrome: fakeNavidrome({ searchFails: true }).source, spotify: fakeSpotify().source };
    const r = await combineSearch('rick', sources);
    expect(r.songs.map(s => s.id)).toEqual(['spotify:track:SPTR1', 'spotify:track:SPTR2']);
    expect(r.albums.every(a => a.source === 'spotify')).toBe(true);
  });
});

// ─── One source missing ───────────────────────────────────────

describe('unified library, Spotify only', () => {
  it('lists, artist detail and search work without Navidrome', async () => {
    const sources: Sources = { spotify: fakeSpotify().source };
    const { albums, artists } = await mergedLists(sources);
    expect(albums.map(a => a.id)).toEqual(['spotify:album:SPAL1', 'spotify:album:SPAL2', 'spotify:album:SPAL3']);
    expect(albums.every(a => a.source === 'spotify' && !a.alternates)).toBe(true);

    const detail = await getArtistDetail('spotify:artist:SPAR1', sources, artists);
    expect(detail.albums.map(a => a.id)).toEqual(['spotify:album:SPAL1', 'spotify:album:SPAL3']);

    const r = await combineSearch('rick', sources);
    expect(r.songs).toHaveLength(2);
  });

  it('Navidrome ids reject with "Navidrome is not connected"', () => {
    expect(() => routeSource('nd-al-1', { spotify: fakeSpotify().source })).toThrow('Navidrome is not connected');
  });
});

describe('unified library, Navidrome only', () => {
  it('lists, artist detail and search work without Spotify', async () => {
    const sources: Sources = { navidrome: fakeNavidrome().source };
    const { albums, artists } = await mergedLists(sources);
    expect(albums.map(a => a.id)).toEqual(['nd-al-1', 'nd-al-2', 'nd-al-3']);
    expect(albums.every(a => a.source === 'navidrome' && !a.alternates)).toBe(true);

    const detail = await getArtistDetail('nd-ar-1', sources, artists);
    expect(detail.albums.map(a => a.id)).toEqual(['nd-al-1', 'nd-al-3']);

    const r = await combineSearch('rick', sources);
    expect(r.songs.map(s => s.id)).toEqual(['nd-tr-1']);
  });

  it('Spotify ids reject with "Spotify is not connected"', () => {
    expect(() => routeSource('spotify:album:SPAL1', { navidrome: fakeNavidrome().source })).toThrow('Spotify is not connected');
  });
});

// ─── Stars ────────────────────────────────────────────────────

describe('toggleStar routing', () => {
  it('a spotify: id stars through the Spotify library endpoint only', async () => {
    const nd = fakeNavidrome();
    const sp = fakeSpotify();
    const sources: Sources = { navidrome: nd.source, spotify: sp.source };
    const id = 'spotify:track:SPTR2';
    await routeSource(id, sources).setStarred(id, 'song', true);
    await routeSource(id, sources).setStarred(id, 'song', false);
    expect(sp.calls).toEqual([
      { path: '/me/library?uris=spotify%3Atrack%3ASPTR2', method: 'PUT' },
      { path: '/me/library?uris=spotify%3Atrack%3ASPTR2', method: 'DELETE' },
    ]);
    expect(nd.api.star).not.toHaveBeenCalled();
    expect(nd.api.unstar).not.toHaveBeenCalled();
  });

  it('a Navidrome id stars through Subsonic only', async () => {
    const nd = fakeNavidrome();
    const sp = fakeSpotify();
    const sources: Sources = { navidrome: nd.source, spotify: sp.source };
    await routeSource('nd-al-1', sources).setStarred('nd-al-1', 'album', true);
    await routeSource('nd-tr-1', sources).setStarred('nd-tr-1', 'song', false);
    expect(nd.api.star).toHaveBeenCalledWith('nd-al-1', 'album');
    expect(nd.api.unstar).toHaveBeenCalledWith('nd-tr-1', 'song');
    expect(sp.calls).toEqual([]);
  });
});

// ─── Small integration helpers ────────────────────────────────

describe('"&" and "and" in artist credits', () => {
  it('give the same primary artist and album key', () => {
    expect(primaryArtist('Simon & Garfunkel')).toBe(primaryArtist('Simon and Garfunkel'));
    expect(albumKey(ndAlbum('a', 'Bookends', 'Simon & Garfunkel')))
      .toBe(albumKey(ndAlbum('b', 'Bookends', 'Simon and Garfunkel')));
  });

  it('still keep different albums apart', () => {
    expect(albumKey(ndAlbum('a', 'Bookends', 'Simon & Garfunkel')))
      .not.toBe(albumKey(ndAlbum('b', 'Graceland', 'Paul Simon')));
  });
});

describe('sourcesLabel', () => {
  it('names the connected sources', () => {
    expect(sourcesLabel(true, true)).toBe('NAVIDROME + SPOTIFY');
    expect(sourcesLabel(true, false)).toBe('NAVIDROME');
    expect(sourcesLabel(false, true)).toBe('SPOTIFY');
    expect(sourcesLabel(false, false)).toBe('NO SOURCE');
  });
});
