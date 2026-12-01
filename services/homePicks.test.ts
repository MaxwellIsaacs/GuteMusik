import { describe, it, expect } from 'vitest';
import {
  dayKey, hashSeed, seededIndex, seededShuffle, albumsOfArtist, pickSpotlight, decadeOf, groupByDecade, pickDecade,
  dailyServerAlbum, pinAsAlbum, DECADE_MIN_ALBUMS,
} from './homePicks';
import { Album, Artist } from '../types';

const al = (id: string, artist: string, year?: string, extra: Partial<Album> = {}): Album => ({
  id, title: id, artist, year, trackCount: 1, size: 'medium', cover: '', ...extra,
});
const ar = (id: string, name: string, extra: Partial<Artist> = {}): Artist => ({
  id, name, genre: '', albumCount: 0, cover: '', desc: '', ...extra,
});

describe('daily seeds', () => {
  it('keys by local calendar day', () => {
    expect(dayKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(dayKey(new Date(2026, 10, 27, 0, 1))).toBe('2026-11-27');
  });

  it('is deterministic and in range', () => {
    expect(hashSeed('abc')).toBe(hashSeed('abc'));
    expect(hashSeed('abc')).not.toBe(hashSeed('abd'));
    for (const d of ['2026-11-27', '2026-11-28', '2027-01-01']) {
      const i = seededIndex(d, 7);
      expect(i).toBeGreaterThanOrEqual(0);
      expect(i).toBeLessThan(7);
      expect(seededIndex(d, 7)).toBe(i);
    }
    expect(seededIndex('x', 0)).toBe(-1);
  });

  it('varies across days', () => {
    const picks = new Set(Array.from({ length: 30 }, (_, i) => seededIndex(`spotlight|2026-11-${String(i + 1).padStart(2, '0')}`, 10)));
    expect(picks.size).toBeGreaterThan(3);
  });

  it('shuffles as a permutation without touching the input', () => {
    const xs = [1, 2, 3, 4, 5, 6, 7, 8];
    const a = seededShuffle(xs, 'd1');
    expect(xs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect([...a].sort()).toEqual(xs);
    expect(seededShuffle(xs, 'd1')).toEqual(a);
  });
});

describe('spotlight', () => {
  const albums = [
    al('1', 'Low', '1994', { artistId: 'nd-low' }),
    al('2', 'Low', '2018', { artistId: 'nd-low' }),
    al('3', 'The Cure', '1989'),
    al('4', 'Cure', '1982'),
    al('5', 'Solo', '2000'),
  ];
  const artists = [ar('nd-low', 'Low'), ar('spotify:artist:c', 'Cure'), ar('s', 'Solo'), ar('none', 'Nobody')];

  it('matches albums by id or normalized name', () => {
    expect(albumsOfArtist(artists[0], albums).map(a => a.id)).toEqual(['1', '2']);
    expect(albumsOfArtist(artists[1], albums).map(a => a.id)).toEqual(['3', '4']); // "The" is dropped
    expect(albumsOfArtist(ar('x', 'Lowe'), albums)).toEqual([]);
    expect(albumsOfArtist(ar('alt', 'Other', { alternates: [{ source: 'navidrome', id: 'nd-low' }] }), albums)).toHaveLength(2);
  });

  it('picks the same artist all day, from those with enough albums, newest album first', () => {
    const p = pickSpotlight(artists, albums, '2026-11-27')!;
    expect(['Low', 'Cure']).toContain(p.artist.name);
    expect(pickSpotlight([...artists].reverse(), albums, '2026-11-27')!.artist.id).toBe(p.artist.id);
    expect(p.albums[0].year! >= p.albums[1].year!).toBe(true);
  });

  it('falls back to one-album artists, and to null with nothing', () => {
    expect(pickSpotlight([ar('s', 'Solo')], albums, 'd')!.albums.map(a => a.id)).toEqual(['5']);
    expect(pickSpotlight([ar('none', 'Nobody')], albums, 'd')).toBeNull();
    expect(pickSpotlight([], [], 'd')).toBeNull();
  });
});

describe('decade pick', () => {
  it('groups albums by decade, skipping unknown years', () => {
    expect(decadeOf('1994')).toBe(1990);
    expect(decadeOf('2000-05-01')).toBe(2000);
    expect(decadeOf(undefined)).toBeNull();
    expect(decadeOf('unknown')).toBeNull();
    expect(decadeOf('0000')).toBeNull();
    const g = groupByDecade([al('a', 'x', '2011'), al('b', 'x', '1994'), al('c', 'x'), al('d', 'x', '1999')]);
    expect([...g.keys()]).toEqual([1990, 2010]);
    expect(g.get(1990)!.map(a => a.id)).toEqual(['b', 'd']);
  });

  const lib = [
    ...Array.from({ length: DECADE_MIN_ALBUMS }, (_, i) => al(`n${i}`, 'x', `199${i}`)),
    ...Array.from({ length: DECADE_MIN_ALBUMS + 2 }, (_, i) => al(`t${i}`, 'x', `201${i}`)),
    al('lonely', 'x', '1971'),
  ];

  it('rotates daily over decades with enough albums', () => {
    const seen = new Set<number>();
    for (let d = 1; d <= 28; d++) {
      const p = pickDecade(lib, `2026-02-${String(d).padStart(2, '0')}`, null, 20)!;
      expect([1990, 2010]).toContain(p.decade);
      expect(p.albums.every(a => decadeOf(a.year) === p.decade)).toBe(true);
      seen.add(p.decade);
    }
    expect(seen.size).toBe(2);
    expect(pickDecade(lib, 'same', null, 20)).toEqual(pickDecade(lib, 'same', null, 20));
  });

  it('honours a chosen decade, even a thin one, and caps the list', () => {
    expect(pickDecade(lib, 'd', 1970, 20)!.albums.map(a => a.id)).toEqual(['lonely']);
    expect(pickDecade(lib, 'd', 2010, 3)!.albums).toHaveLength(3);
    // A chosen decade that no longer has albums falls back to the rotation.
    expect([1990, 2010]).toContain(pickDecade(lib, 'd', 1950, 20)!.decade);
    expect(pickDecade([al('x', 'y')], 'd', null, 20)).toBeNull();
  });
});

describe('banner picks', () => {
  it('takes a daily server album, or any album without a server', () => {
    const lib = [al('s1', 'x', undefined, { source: 'spotify' }), al('n1', 'x', undefined, { source: 'navidrome' }), al('n2', 'x')];
    for (const d of ['a', 'b', 'c', 'd']) expect(['n1', 'n2']).toContain(dailyServerAlbum(lib, d)!.id);
    expect(dailyServerAlbum([lib[0]], 'a')!.id).toBe('s1');
    expect(dailyServerAlbum([], 'a')).toBeUndefined();
  });

  it('turns a pinned album into a renderable album', () => {
    expect(pinAsAlbum({ kind: 'album', id: 'a', title: 'T', subtitle: 'Low', cover: 'c', source: 'navidrome' }))
      .toMatchObject({ id: 'a', title: 'T', artist: 'Low', cover: 'c', source: 'navidrome', trackCount: 0 });
  });
});
