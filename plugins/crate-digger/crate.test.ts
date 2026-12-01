import { describe, it, expect } from 'vitest';
import { Album, Track } from '../../types';
import {
  CrateAlbum, CrateSong, addedAndForgotten, bSides, combineCrate, crateOf, crateSeed, hashSeed, isoWeek,
  mulberry32, navidromeSections, neverPlayed, shuffle, staleSpotifyAlbums, CRATE_MAX,
} from './crate';

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-27T12:00:00Z');

const album = (id: string, artist: string, extra: Partial<Album> = {}): Album => ({
  id, title: `Album ${id}`, artist, artistId: artist, trackCount: 10, size: 'medium', cover: '', ...extra,
});
const track = (id: string, albumId = 'x'): Track => ({
  id, title: `T ${id}`, artist: 'A', album: albumId, albumId, duration: '3:00', bitrate: '', format: 'FLAC', liked: false,
});

// Fixture library: three artists.
//  A: heavy rotation, album a1 (10 tracks, 2 never played), album a2 (10 tracks, 1 never played)
//  B: lighter, album b1; single bs (1 track, many plays)
//  C: album c1 added 200 days ago, never played; album c2 added 10 days ago, never played
const albums: CrateAlbum[] = [
  { album: album('a1', 'A'), playCount: 0, created: NOW - 400 * DAY },
  { album: album('a2', 'A'), playCount: 0, created: NOW - 400 * DAY },
  { album: album('b1', 'B'), playCount: 0, created: NOW - 300 * DAY },
  { album: album('bs', 'B', { trackCount: 1, releaseType: 'single' }), playCount: 0, created: NOW - 300 * DAY },
  { album: album('c1', 'C'), playCount: 0, created: NOW - 200 * DAY },
  { album: album('c2', 'C'), playCount: 0, created: NOW - 10 * DAY },
];
const songs: CrateSong[] = [];
for (const [albumId, counts] of Object.entries({
  a1: [9, 8, 7, 6, 5, 4, 3, 2, 0, 0],
  a2: [5, 5, 5, 4, 4, 3, 2, 1, 1, 0],
  b1: [3, 2, 2, 1, 1, 1, 1, 1, 1, 1],
  bs: [40],
  c1: [0, 0, 0, 0, 0, 0, 0, 0],
  c2: [0, 0, 0, 0, 0],
})) counts.forEach((playCount, i) => songs.push({ track: track(`${albumId}-${i}`, albumId), albumId, playCount }));

describe('week and seed', () => {
  it('isoWeek follows ISO-8601 across year edges', () => {
    expect(isoWeek(new Date(2026, 10, 27)).key).toBe('2026-W48');
    expect(isoWeek(new Date(2026, 10, 23)).key).toBe('2026-W48'); // Monday
    expect(isoWeek(new Date(2026, 10, 22)).key).toBe('2026-W47'); // Sunday before
    expect(isoWeek(new Date(2021, 0, 3)).key).toBe('2020-W53');
    expect(isoWeek(new Date(2024, 11, 30)).key).toBe('2025-W01');
  });

  it('mulberry32 is deterministic and in [0,1)', () => {
    const a = mulberry32(42), b = mulberry32(42);
    const xs = Array.from({ length: 50 }, () => a());
    expect(xs).toEqual(Array.from({ length: 50 }, () => b()));
    expect(xs.every(x => x >= 0 && x < 1)).toBe(true);
  });

  it('seeds differ by week and by reroll', () => {
    expect(crateSeed('2026-W48', 0)).toBe(crateSeed('2026-W48', 0));
    expect(crateSeed('2026-W48', 0)).not.toBe(crateSeed('2026-W48', 1));
    expect(crateSeed('2026-W48', 0)).not.toBe(crateSeed('2026-W49', 0));
    expect(hashSeed('')).toBe(0x811c9dc5);
  });

  it('shuffle keeps every item', () => {
    const xs = [1, 2, 3, 4, 5, 6];
    expect(shuffle(xs, mulberry32(1)).sort()).toEqual(xs);
  });
});

describe('ingredients', () => {
  it('never played: zero-play tracks on played albums only, two per album', () => {
    const out = neverPlayed(songs, albums, mulberry32(7));
    const ids = out.map(t => t.id).sort();
    expect(ids).toEqual(['a1-8', 'a1-9', 'a2-9']);
  });

  it('added and forgotten: old and barely played, not recent additions', () => {
    const out = addedAndForgotten(songs, albums, NOW, mulberry32(3));
    expect(out.albums.map(a => a.id)).toEqual(['c1']);
    expect(out.tracks).toHaveLength(2);
    expect(out.tracks.every(t => t.albumId === 'c1')).toBe(true);
  });

  it('B-sides: least-played album tracks of top artists, never singles', () => {
    const out = bSides(songs, albums, mulberry32(5));
    expect(out.artists).toEqual(['A', 'B']); // A 74 plays, B 54 counting the single; C none
    const ids = out.tracks.map(t => t.id);
    expect(ids).toHaveLength(4);
    expect(ids.some(id => id.startsWith('bs'))).toBe(false);
    // A's bottom third (7 of 20 by plays) holds only tracks with at most 2 plays.
    const playsOf = new Map(songs.map(s => [s.track.id, s.playCount]));
    for (const id of ids.filter(i => i.startsWith('a'))) expect(playsOf.get(id)).toBeLessThanOrEqual(2);
  });

  it('stale Spotify albums: Spotify-only, not recently played, not singles', () => {
    const lib = [
      album('spotify:album:1', 'S'), album('spotify:album:2', 'S'), album('spotify:album:3', 'S', { trackCount: 1 }), album('nav1', 'N'),
    ];
    const out = staleSpotifyAlbums(lib, new Set(['spotify:album:2']), mulberry32(1));
    expect(out.map(a => a.id)).toEqual(['spotify:album:1']);
  });
});

describe('the crate', () => {
  it('combine interleaves, dedupes and caps', () => {
    const a = ['1', '2', '3'].map(id => track(id));
    const b = ['2', '4'].map(id => track(id));
    expect(combineCrate([a, b]).map(t => t.id)).toEqual(['1', '2', '3', '4']);
    const many = Array.from({ length: 60 }, (_, i) => track(`m${i}`));
    expect(combineCrate([many])).toHaveLength(CRATE_MAX);
  });

  it('is stable for a seed and changes on reroll', () => {
    const build = (roll: number) => crateOf({ ...navidromeSections(songs, albums, NOW, crateSeed('2026-W48', roll)), spotify: null }).map(t => t.id);
    expect(build(0)).toEqual(build(0));
    expect(build(0).join()).not.toBe(build(1).join());
  });

  it('fills 25-40 on a bigger library', () => {
    const big: CrateAlbum[] = [];
    const bigSongs: CrateSong[] = [];
    for (let a = 0; a < 30; a++) {
      const id = `al${a}`;
      big.push({ album: album(id, `artist${a % 10}`), playCount: 0, created: NOW - (a % 2 ? 100 : 5) * DAY });
      for (let t = 0; t < 10; t++) bigSongs.push({ track: track(`${id}-${t}`, id), albumId: id, playCount: a % 3 === 0 ? 0 : (t * a) % 7 });
    }
    const crate = crateOf({ ...navidromeSections(bigSongs, big, NOW, crateSeed('2026-W48', 0)), spotify: null });
    expect(crate.length).toBeGreaterThanOrEqual(25);
    expect(crate.length).toBeLessThanOrEqual(40);
    expect(new Set(crate.map(t => t.id)).size).toBe(crate.length);
  });
});
