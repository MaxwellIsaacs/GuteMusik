import { describe, expect, it } from 'vitest';
import { Album, Artist, SourceId } from '../../types';
import { combineSearch, getArtistDetail, routeSource } from './library';
import { LibrarySource, SearchResults } from './types';

const album = (id: string, title: string, source: SourceId): Album =>
  ({ id, title, artist: 'X', trackCount: 1, size: 'medium', cover: '', source });
const artist = (id: string, source: SourceId, alternates?: Artist['alternates']): Artist =>
  ({ id, name: 'X', genre: '', albumCount: 1, cover: '', desc: '', source, alternates });

const fail = () => Promise.reject(new Error('boom'));

function fakeSource(id: SourceId, over: Partial<LibrarySource> = {}): LibrarySource {
  return {
    id,
    getAlbums: async () => [],
    getAlbum: fail,
    getArtists: async () => [],
    getArtist: fail,
    getPlaylists: async () => [],
    getPlaylist: fail,
    getStarred: async () => ({ songs: [], albums: [] }),
    search: async () => ({ songs: [], albums: [], artists: [] }),
    setStarred: fail,
    ...over,
  };
}

describe('routeSource', () => {
  const nd = fakeSource('navidrome');
  const sp = fakeSource('spotify');
  it('routes by id prefix', () => {
    expect(routeSource('ar-1', { navidrome: nd, spotify: sp })).toBe(nd);
    expect(routeSource('spotify:artist:1', { navidrome: nd, spotify: sp })).toBe(sp);
  });
  it('throws when the owning source is missing', () => {
    expect(() => routeSource('spotify:album:1', { navidrome: nd })).toThrow('Spotify is not connected');
    expect(() => routeSource('al-1', { spotify: sp })).toThrow('Navidrome is not connected');
  });
});

describe('getArtistDetail', () => {
  const ndArtist = artist('ar-1', 'navidrome', [{ source: 'spotify', id: 'spotify:artist:9' }]);
  const nd = fakeSource('navidrome', {
    getArtist: async () => ({ artist: ndArtist, albums: [album('al-1', 'Local Only', 'navidrome')] }),
  });

  it('includes albums from both sides when they differ', async () => {
    const sp = fakeSource('spotify', {
      getArtist: async id => {
        expect(id).toBe('spotify:artist:9');
        return { artist: artist(id, 'spotify'), albums: [album('spotify:album:5', 'Cloud Only', 'spotify')] };
      },
    });
    const r = await getArtistDetail('ar-1', { navidrome: nd, spotify: sp }, [ndArtist]);
    expect(r.artist.id).toBe('ar-1');
    const ids = r.albums.map(a => a.id);
    expect(ids).toContain('al-1');
    expect(ids).toContain('spotify:album:5');
  });

  it('keeps release kinds; a Navidrome album without one takes its Spotify match\'s', async () => {
    const ndKinds = fakeSource('navidrome', {
      getArtist: async () => ({
        artist: ndArtist,
        albums: [album('al-1', 'Shared', 'navidrome'), { ...album('al-2', 'Tagged', 'navidrome'), releaseType: 'ep' }],
      }),
    });
    const sp = fakeSource('spotify', {
      getArtist: async id => ({
        artist: artist(id, 'spotify'),
        albums: [
          { ...album('spotify:album:1', 'Shared', 'spotify'), releaseType: 'single' },
          { ...album('spotify:album:2', 'Tagged', 'spotify'), releaseType: 'album' },
          { ...album('spotify:album:3', 'Featured', 'spotify'), releaseType: 'appears_on' },
        ],
      }),
    });
    const r = await getArtistDetail('ar-1', { navidrome: ndKinds, spotify: sp }, [ndArtist]);
    expect(r.albums.map(a => [a.id, a.releaseType])).toEqual([
      ['al-1', 'single'],
      ['al-2', 'ep'],
      ['spotify:album:3', 'appears_on'],
    ]);
  });

  it('returns the primary result when the alternate rejects', async () => {
    const sp = fakeSource('spotify');
    const r = await getArtistDetail('ar-1', { navidrome: nd, spotify: sp }, [ndArtist]);
    expect(r.artist.id).toBe('ar-1');
    expect(r.albums.map(a => a.id)).toEqual(['al-1']);
  });

  it('ignores an alternate whose source is unavailable', async () => {
    const r = await getArtistDetail('ar-1', { navidrome: nd }, [ndArtist]);
    expect(r.albums.map(a => a.id)).toEqual(['al-1']);
  });

  it('finds the same-named artist in the other source when the list does not link them', async () => {
    const unlinked = artist('ar-2', 'navidrome');
    const kodakNd = fakeSource('navidrome', {
      getArtist: async () => ({ artist: { ...unlinked, name: 'Kodak Black' }, albums: [album('al-9', 'Local', 'navidrome')] }),
    });
    const sp = fakeSource('spotify', {
      search: async () => ({ songs: [], albums: [], artists: [{ ...artist('spotify:artist:7', 'spotify'), name: 'kodak  black' }] }),
      getArtist: async id => ({ artist: artist(id, 'spotify'), albums: [album('spotify:album:7', 'Streamed', 'spotify')] }),
    });
    const r = await getArtistDetail('ar-2', { navidrome: kodakNd, spotify: sp }, [unlinked]);
    expect(r.albums.map(a => a.id).sort()).toEqual(['al-9', 'spotify:album:7']);
  });

  it('does not link a different artist that only matches in search', async () => {
    const sp = fakeSource('spotify', {
      search: async () => ({ songs: [], albums: [], artists: [{ ...artist('spotify:artist:8', 'spotify'), name: 'Someone Else' }] }),
    });
    const r = await getArtistDetail('ar-1', { navidrome: nd, spotify: sp }, []);
    expect(r.albums.map(a => a.id)).toEqual(['al-1']);
  });

  it('rejects when the owning source is missing', async () => {
    await expect(getArtistDetail('spotify:artist:9', { navidrome: nd }, [])).rejects.toThrow('Spotify is not connected');
  });
});

describe('combineSearch', () => {
  const results: SearchResults = {
    songs: [],
    albums: [album('al-1', 'Found', 'navidrome')],
    artists: [],
  };

  it('survives a rejecting source', async () => {
    const nd = fakeSource('navidrome', { search: async () => results });
    const sp = fakeSource('spotify', { search: fail });
    const r = await combineSearch('q', { navidrome: nd, spotify: sp });
    expect(r.albums.map(a => a.id)).toEqual(['al-1']);
    expect(r.songs).toEqual([]);
    expect(r.artists).toEqual([]);
  });

  it('includes distinct results from both sources', async () => {
    const nd = fakeSource('navidrome', { search: async () => results });
    const sp = fakeSource('spotify', {
      search: async () => ({ songs: [], albums: [album('spotify:album:7', 'Other', 'spotify')], artists: [] }),
    });
    const r = await combineSearch('q', { navidrome: nd, spotify: sp });
    const ids = r.albums.map(a => a.id);
    expect(ids).toContain('al-1');
    expect(ids).toContain('spotify:album:7');
  });

  it('works with no sources', async () => {
    expect(await combineSearch('q', {})).toEqual({ songs: [], albums: [], artists: [] });
  });
});
