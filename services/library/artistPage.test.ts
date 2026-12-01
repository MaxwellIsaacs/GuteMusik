import { describe, expect, it } from 'vitest';
import { Album, Track } from '../../types';
import {
  artistCrumb, artistSources, hasOtherCredits, kindCounts,
  filterAlbumsByAvailability, filterTracksByAvailability, mergeTopTracks, releaseKind, releaseYear,
} from './artistPage';

const album = (id: string, year: string | undefined, extra: Partial<Album> = {}): Album => ({
  id, title: id, artist: 'A', year, trackCount: 10, size: 'medium', cover: '', ...extra,
});
const track = (id: string, title: string, extra: Partial<Track> = {}): Track => ({
  id, title, artist: 'A', album: '', duration: '3:00', bitrate: '', format: '', liked: false, ...extra,
});

describe('artistSources', () => {
  it('unions sources and alternates, Navidrome first', () => {
    expect(artistSources([{ source: 'spotify' }, null, { source: 'navidrome', alternates: [{ source: 'spotify' }] }]))
      .toEqual(['navidrome', 'spotify']);
    expect(artistSources([{ source: 'spotify' }])).toEqual(['spotify']);
    expect(artistSources([undefined, {}])).toEqual([]);
  });
});

describe('releaseYear / releaseKind', () => {
  it('reads the first four-digit year', () => {
    expect(releaseYear('2004')).toBe(2004);
    expect(releaseYear('2004-05-01')).toBe(2004);
    expect(releaseYear('')).toBeNull();
    expect(releaseYear(undefined)).toBeNull();
  });
  it('prefers the source kind, else guesses from track count', () => {
    expect(releaseKind({ releaseType: 'appears_on', trackCount: 12 })).toBe('appears_on');
    expect(releaseKind({ trackCount: 2 })).toBe('single');
    expect(releaseKind({ trackCount: 5 })).toBe('ep');
    expect(releaseKind({ trackCount: 11 })).toBe('album');
  });
});

describe('artistCrumb', () => {
  it('builds ARTIST · SOURCES · YEARS · N ALBUMS from own releases', () => {
    const albums = [
      album('a', '2004'), album('b', '2024-03-01'), album('c', '2010', { trackCount: 1 }),
      album('d', '1990', { releaseType: 'appears_on' }),
    ];
    expect(artistCrumb(['navidrome', 'spotify'], albums)).toEqual(['ARTIST', 'NAVIDROME + SPOTIFY', '2004–2024', '2 ALBUMS']);
  });
  it('single year, one album', () => {
    expect(artistCrumb(['spotify'], [album('a', '2020')])).toEqual(['ARTIST', 'SPOTIFY', '2020', '1 ALBUM']);
  });
  it('omits what it cannot compute; counts releases when there are no full albums', () => {
    expect(artistCrumb([], [])).toEqual(['ARTIST']);
    expect(artistCrumb([], [album('s1', undefined, { trackCount: 1 }), album('s2', undefined, { trackCount: 2 })]))
      .toEqual(['ARTIST', '2 RELEASES']);
  });
});

describe('kindCounts', () => {
  it('counts kinds in display order', () => {
    expect(kindCounts([album('a', '1'), album('s', '1', { trackCount: 1 }), album('b', '1'), album('x', '1', { releaseType: 'appears_on' })]))
      .toEqual([{ kind: 'album', count: 2 }, { kind: 'single', count: 1 }, { kind: 'appears_on', count: 1 }]);
  });
});

describe('mergeTopTracks', () => {
  it('keeps Spotify order, swaps in Navidrome copies, appends the rest, dedupes, limits', () => {
    const sp = [track('s1', 'One'), track('s2', 'Two (Remastered 2011)'), track('s3', 'Three')];
    const nd = [track('n2', 'Two'), track('n4', 'Four'), track('n1dup', 'one')];
    expect(mergeTopTracks(nd, sp, 10).map(t => t.id)).toEqual(['n1dup', 'n2', 's3', 'n4']);
    expect(mergeTopTracks(nd, sp, 2).map(t => t.id)).toEqual(['n1dup', 'n2']);
  });
  it('works with one source', () => {
    expect(mergeTopTracks([], [track('s1', 'One')], 5).map(t => t.id)).toEqual(['s1']);
    expect(mergeTopTracks([track('n1', 'One')], [], 5).map(t => t.id)).toEqual(['n1']);
  });
});

describe('hasOtherCredits', () => {
  it('flags features and other artists', () => {
    expect(hasOtherCredits({ artist: 'A' }, { name: 'A' })).toBe(false);
    expect(hasOtherCredits({ artist: 'A, B', artists: [{ name: 'A' }, { name: 'B' }] }, { name: 'A' })).toBe(true);
    expect(hasOtherCredits({ artist: 'B' }, { name: 'A' })).toBe(true);
  });
});

describe('availability filter', () => {
  const albums = [
    album('nd', '2001', { source: 'navidrome' }),
    album('sp', '2002', { source: 'spotify' }),
    album('both', '2003', { source: 'spotify', alternates: [{ source: 'navidrome', id: 'nd-both' }] }),
  ];
  it('keeps albums Navidrome has for downloaded, the rest for not downloaded', () => {
    expect(filterAlbumsByAvailability(albums, 'all')).toEqual(albums);
    expect(filterAlbumsByAvailability(albums, 'downloaded').map(a => a.id)).toEqual(['nd', 'both']);
    expect(filterAlbumsByAvailability(albums, 'not-downloaded').map(a => a.id)).toEqual(['sp']);
  });

  it('keys tracks on the source they play from', () => {
    const tracks = [track('t1', 'One', { source: 'navidrome' }), track('t2', 'Two', { source: 'spotify' })];
    expect(filterTracksByAvailability(tracks, 'downloaded').map(t => t.id)).toEqual(['t1']);
    expect(filterTracksByAvailability(tracks, 'not-downloaded').map(t => t.id)).toEqual(['t2']);
  });
});
