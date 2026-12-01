import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SubsonicAPI, ServerConfig, songArtists } from './subsonic';

const CONFIG = {
  url: 'http://example.com',
  username: 'user',
  password: 'pass',
};

/** Build a successful subsonic-response JSON body, merging `extra` into the response. */
function okResponse(extra: Record<string, unknown> = {}) {
  return {
    'subsonic-response': {
      status: 'ok' as const,
      version: '1.16.1',
      type: 'lumina',
      serverVersion: '1.0.0',
      openSubsonic: false,
      ...extra,
    },
  };
}

function failedResponse(message = 'error') {
  return {
    'subsonic-response': {
      status: 'failed' as const,
      version: '1.16.1',
      type: 'lumina',
      serverVersion: '1.0.0',
      openSubsonic: false,
      error: { code: 0, message },
    },
  };
}

/** Create a mock fetch that resolves with `body` and captures the URL. */
function mockFetch(body: unknown) {
  const calls: string[] = [];
  const mock = vi.fn(async (url: string | URL | Request) => {
    calls.push(url.toString());
    return {
      ok: true,
      json: async () => body,
    } as Response;
  });
  return { mock, calls };
}

describe('SubsonicAPI', () => {
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  // ─── 1. Hex-encoded password auth ─────────────────────────────────
  it('test_auth_params_hex_encoded', async () => {
    const { mock, calls } = mockFetch(okResponse());
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.ping();

    expect(calls.length).toBeGreaterThanOrEqual(1);
    const url = new URL(calls[0]);
    expect(url.searchParams.get('u')).toBe('user');
    // 'pass' hex-encoded = '70617373'
    expect(url.searchParams.get('p')).toBe('enc:70617373');
    expect(url.searchParams.has('t')).toBe(false);
    expect(url.searchParams.has('s')).toBe(false);
    expect(url.searchParams.get('v')).toBe('1.16.1');
    expect(url.searchParams.get('c')).toBe('Lumina');
    expect(url.searchParams.get('f')).toBe('json');
  });

  // ─── 3. getAlbums URL ────────────────────────────────────────────
  it('test_get_albums_url', async () => {
    const { mock, calls } = mockFetch(
      okResponse({ albumList2: { album: [] } }),
    );
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.getAlbums('newest', 50);

    expect(calls.length).toBeGreaterThanOrEqual(1);
    const url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/getAlbumList2');
    expect(url.searchParams.get('type')).toBe('newest');
    expect(url.searchParams.get('size')).toBe('50');
    expect(url.searchParams.get('offset')).toBe('0');
  });

  // ─── 4. getAlbums pagination ─────────────────────────────────────
  it('test_get_albums_pagination', async () => {
    const page1Albums = Array.from({ length: 5 }, (_, i) => ({
      id: `a${i}`,
      name: `Album ${i}`,
      artist: 'Artist',
      songCount: 10,
    }));
    const page2Albums = [
      { id: 'a5', name: 'Album 5', artist: 'Artist', songCount: 10 },
    ];

    let callCount = 0;
    const calls: string[] = [];
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      calls.push(url.toString());
      callCount++;
      const body =
        callCount === 1
          ? okResponse({ albumList2: { album: page1Albums } })
          : okResponse({ albumList2: { album: page2Albums } });
      return { ok: true, json: async () => body } as Response;
    });

    const api = new SubsonicAPI(CONFIG);
    const albums = await api.getAlbums('newest', 5);

    // Should have made 2 fetch calls
    expect(calls.length).toBe(2);
    // Second call should have offset=5
    const url2 = new URL(calls[1]);
    expect(url2.searchParams.get('offset')).toBe('5');
    // Should return all 6 albums
    expect(albums.length).toBe(6);
  });

  // ─── 5. getAlbum URL ─────────────────────────────────────────────
  it('test_get_album_url', async () => {
    const { mock, calls } = mockFetch(
      okResponse({
        album: {
          id: 'al-1',
          name: 'Test Album',
          artist: 'Artist',
          songCount: 2,
          song: [],
        },
      }),
    );
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.getAlbum('al-1');

    const url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/getAlbum');
    expect(url.searchParams.get('id')).toBe('al-1');
  });

  // ─── 6. getArtist URL ────────────────────────────────────────────
  it('test_get_artist_url', async () => {
    const { mock, calls } = mockFetch(
      okResponse({
        artist: {
          id: 'ar-1',
          name: 'Test Artist',
          albumCount: 0,
          album: [],
        },
      }),
    );
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.getArtist('ar-1');

    const url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/getArtist');
    expect(url.searchParams.get('id')).toBe('ar-1');
  });

  // ─── 6b. getArtist release kinds ─────────────────────────────────
  it('getArtist reads OpenSubsonic releaseTypes and marks Appears On', async () => {
    const { mock } = mockFetch(
      okResponse({
        artist: {
          id: 'ar-1',
          name: 'Test Artist',
          album: [
            { id: 'a', name: 'LP', songCount: 10, artistId: 'ar-1', releaseTypes: ['Album'] },
            { id: 'b', name: 'Four Songs', songCount: 4, artistId: 'ar-1', releaseTypes: ['EP'] },
            { id: 'c', name: 'Best Of', songCount: 18, artistId: 'ar-1', releaseTypes: ['Album', 'Compilation'] },
            { id: 'd', name: 'Untagged', songCount: 2, artistId: 'ar-1' },
            { id: 'e', name: 'Their Record', songCount: 9, artistId: 'ar-2', artists: [{ id: 'ar-2', name: 'Other' }] },
            { id: 'f', name: 'Duet', songCount: 9, artistId: 'ar-2', artists: [{ id: 'ar-2' }, { id: 'ar-1' }] },
          ],
        },
      }),
    );
    globalThis.fetch = mock;

    const { albums } = await new SubsonicAPI(CONFIG).getArtist('ar-1');
    expect(albums.map(a => [a.id, a.releaseType])).toEqual([
      ['a', 'album'],
      ['b', 'ep'],
      ['c', 'compilation'],
      ['d', undefined],
      ['e', 'appears_on'],
      ['f', undefined],
    ]);
  });

  // ─── 7. getArtists URL ───────────────────────────────────────────
  it('test_get_artists_url', async () => {
    const { mock, calls } = mockFetch(
      okResponse({ artists: { index: [] } }),
    );
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.getArtists();

    const url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/getArtists');
  });

  // ─── 8. search URL ───────────────────────────────────────────────
  it('test_search_url', async () => {
    const { mock, calls } = mockFetch(
      okResponse({ searchResult3: {} }),
    );
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.search('hello');

    const url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/search3');
    expect(url.searchParams.get('query')).toBe('hello');
    expect(url.searchParams.get('songCount')).toBe('20');
    expect(url.searchParams.get('albumCount')).toBe('10');
    expect(url.searchParams.get('artistCount')).toBe('10');
  });

  // ─── 9. getPlaylists URL ─────────────────────────────────────────
  it('test_get_playlists_url', async () => {
    const { mock, calls } = mockFetch(
      okResponse({ playlists: { playlist: [] } }),
    );
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.getPlaylists();

    const url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/getPlaylists');
  });

  // ─── 10. createPlaylist URL ───────────────────────────────────────
  it('test_create_playlist_url', async () => {
    const { mock, calls } = mockFetch(
      okResponse({
        playlist: { id: 'pl-1', name: 'My List', songCount: 0 },
      }),
    );
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.createPlaylist('My List');

    const url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/createPlaylist');
    expect(url.searchParams.get('name')).toBe('My List');
  });

  // ─── 11. addToPlaylist URL ────────────────────────────────────────
  it('test_add_to_playlist_url', async () => {
    const { mock, calls } = mockFetch(okResponse());
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.addToPlaylist('pl-1', ['s1', 's2']);

    const url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/updatePlaylist');
    expect(url.searchParams.get('playlistId')).toBe('pl-1');
    expect(url.searchParams.getAll('songIdToAdd')).toEqual(['s1', 's2']);
  });

  it('removeFromPlaylist sends repeated songIndexToRemove keys (no brackets)', async () => {
    const { mock, calls } = mockFetch(okResponse());
    globalThis.fetch = mock;
    await new SubsonicAPI(CONFIG).removeFromPlaylist('pl-1', [3, 0]);
    const url = new URL(calls[0]);
    expect(url.searchParams.getAll('songIndexToRemove')).toEqual(['3', '0']);
    expect([...url.searchParams.keys()].some(k => k.includes('['))).toBe(false);
  });

  it('updatePlaylist can clear the description', async () => {
    const { mock, calls } = mockFetch(okResponse());
    globalThis.fetch = mock;
    await new SubsonicAPI(CONFIG).updatePlaylist('pl-1', undefined, '');
    expect(new URL(calls[0]).searchParams.get('comment')).toBe('');
  });

  it('addToPlaylist chunks long lists and skips empty ones', async () => {
    const { mock, calls } = mockFetch(okResponse());
    globalThis.fetch = mock;
    const api = new SubsonicAPI(CONFIG);
    await api.addToPlaylist('pl-1', []);
    expect(calls).toHaveLength(0);
    await api.addToPlaylist('pl-1', Array.from({ length: 160 }, (_, i) => `s${i}`));
    expect(calls).toHaveLength(2);
    expect(new URL(calls[1]).searchParams.getAll('songIdToAdd')).toHaveLength(10);
  });

  it('savePlaylistSongs creates with songs, or replaces and renames an existing playlist', async () => {
    const { mock, calls } = mockFetch(okResponse({ playlist: { id: 'pl-9', name: 'Mix' } }));
    globalThis.fetch = mock;
    const api = new SubsonicAPI(CONFIG);
    const pl = await api.savePlaylistSongs('Mix', ['a', 'b']);
    expect(pl).toMatchObject({ id: 'pl-9', title: 'Mix', count: 2, source: 'navidrome' });
    let url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/createPlaylist');
    expect(url.searchParams.get('name')).toBe('Mix');
    expect(url.searchParams.getAll('songId')).toEqual(['a', 'b']);

    calls.length = 0;
    await api.savePlaylistSongs('Mix 2', ['c'], 'pl-9');
    url = new URL(calls[0]);
    expect(url.searchParams.get('playlistId')).toBe('pl-9');
    expect(url.searchParams.get('name')).toBeNull();
    expect(url.searchParams.getAll('songId')).toEqual(['c']);
    expect(new URL(calls[1]).pathname).toBe('/rest/updatePlaylist');
    expect(new URL(calls[1]).searchParams.get('name')).toBe('Mix 2');
  });

  // ─── 12. star URL ────────────────────────────────────────────────
  it('test_star_url', async () => {
    const { mock, calls } = mockFetch(okResponse());
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.star('song-1');

    const url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/star');
    expect(url.searchParams.get('id')).toBe('song-1');
  });

  // ─── 13. unstar URL ──────────────────────────────────────────────
  it('test_unstar_url', async () => {
    const { mock, calls } = mockFetch(okResponse());
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.unstar('song-1');

    const url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/unstar');
    expect(url.searchParams.get('id')).toBe('song-1');
  });

  // ─── 14. getLyrics URL ────────────────────────────────────────────
  it('test_get_lyrics_url', async () => {
    const { mock, calls } = mockFetch(
      okResponse({ lyrics: { value: 'la la la' } }),
    );
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    await api.getLyrics('Radiohead', 'Creep');

    const url = new URL(calls[0]);
    expect(url.pathname).toBe('/rest/getLyrics');
    expect(url.searchParams.get('artist')).toBe('Radiohead');
    expect(url.searchParams.get('title')).toBe('Creep');
  });

  // ─── 15. getCoverArtUrl ───────────────────────────────────────────
  it('test_cover_art_url', () => {
    const api = new SubsonicAPI(CONFIG);
    const urlStr = api.getCoverArtUrl('cover-1', 500);
    const url = new URL(urlStr);

    expect(url.pathname).toBe('/rest/getCoverArt');
    expect(url.searchParams.get('id')).toBe('cover-1');
    expect(url.searchParams.get('size')).toBe('500');
    expect(url.searchParams.get('u')).toBe('user');
    expect(url.searchParams.get('p')).toBe('enc:70617373');
    expect(url.searchParams.get('v')).toBe('1.16.1');
    expect(url.searchParams.get('c')).toBe('Lumina');
    expect(url.searchParams.get('f')).toBe('json');
  });

  // ─── 16. getStreamUrl ─────────────────────────────────────────────
  it('test_stream_url', () => {
    const api = new SubsonicAPI(CONFIG);
    const urlStr = api.getStreamUrl('track-42');
    const url = new URL(urlStr);

    expect(url.pathname).toBe('/rest/stream');
    expect(url.searchParams.get('id')).toBe('track-42');
    expect(url.searchParams.get('u')).toBe('user');
    expect(url.searchParams.get('p')).toBe('enc:70617373');
  });

  // ─── 17. ping success ────────────────────────────────────────────
  it('test_ping_success', async () => {
    const { mock } = mockFetch(okResponse());
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    const result = await api.ping();
    expect(result).toBe(true);
  });

  // ─── 18. ping failure ────────────────────────────────────────────
  it('test_ping_failure', async () => {
    vi.useFakeTimers();
    const { mock } = mockFetch(failedResponse('auth failed'));
    globalThis.fetch = mock;

    const api = new SubsonicAPI(CONFIG);
    const pingPromise = api.ping();

    // Advance past all retry backoff delays (500ms, 1000ms, 2000ms)
    await vi.advanceTimersByTimeAsync(4000);

    const result = await pingPromise;
    expect(result).toBe(false);
    vi.useRealTimers();
  });
});

describe('songArtists', () => {
  it('maps OpenSubsonic artists to credits', () => {
    expect(songArtists({ artists: [{ id: 'a1', name: 'Kanye West' }, { name: 'Lil Pump' }, null, { id: 'x', name: '' }] }))
      .toEqual({ artists: [{ name: 'Kanye West', id: 'a1' }, { name: 'Lil Pump' }] });
  });

  it('adds nothing without them', () => {
    expect(songArtists({ artist: 'A' })).toEqual({});
    expect(songArtists({ artists: [] })).toEqual({});
  });

  it('getStarredSongsDated keeps the starred time per song', async () => {
    const { mock, calls } = mockFetch(okResponse({ starred2: { song: [
      { id: 's1', title: 'One', artist: 'A', duration: 61, starred: '2026-11-20T10:00:00Z' },
      { id: 's2', title: 'Two', artist: 'B', duration: 5 },
    ] } }));
    globalThis.fetch = mock;
    const out = await new SubsonicAPI(CONFIG).getStarredSongsDated();
    expect(new URL(calls[0]).pathname).toContain('getStarred2');
    expect(out.map(x => [x.track.id, x.at, x.track.liked])).toEqual([['s1', '2026-11-20T10:00:00Z', true], ['s2', '', true]]);
    expect(out[0].track.duration).toBe('1:01');
  });
});

describe('play stats', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  it('getAllSongStats pages the empty-query search3 and keeps play counts', async () => {
    const calls: string[] = [];
    const pages = [
      [{ id: 's1', title: 'One', albumId: 'al1', playCount: 4, played: '2026-11-01T00:00:00Z', duration: 120 }, { id: 's2', title: 'Two', albumId: 'al1' }],
      [{ id: 's3', title: 'Three', albumId: 'al2', playCount: 1 }],
    ];
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      calls.push(url.toString());
      return { ok: true, json: async () => okResponse({ searchResult3: { song: pages[calls.length - 1] ?? [] } }) } as Response;
    });
    const out = await new SubsonicAPI(CONFIG).getAllSongStats(2);
    expect(calls).toHaveLength(2);
    const first = new URL(calls[0]);
    expect(first.pathname).toContain('search3');
    expect(first.searchParams.get('query')).toBe('');
    expect(first.searchParams.get('songOffset')).toBe('0');
    expect(new URL(calls[1]).searchParams.get('songOffset')).toBe('2');
    expect(out.map(s => [s.track.id, s.playCount, s.albumId])).toEqual([['s1', 4, 'al1'], ['s2', 0, 'al1'], ['s3', 1, 'al2']]);
    expect(out[0].played).toBe('2026-11-01T00:00:00Z');
    expect(out[0].track.duration).toBe('2:00');
  });

  it('getAlbumStats keeps playCount and created', async () => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => okResponse({ albumList2: { album: [
      { id: 'al1', name: 'A', artist: 'X', songCount: 9, playCount: 3, created: '2026-01-01T00:00:00Z', releaseTypes: ['Single'] },
    ] } }) } as Response));
    const [a] = await new SubsonicAPI(CONFIG).getAlbumStats();
    expect([a.album.id, a.playCount, a.created, a.album.releaseType]).toEqual(['al1', 3, '2026-01-01T00:00:00Z', 'single']);
  });
});
