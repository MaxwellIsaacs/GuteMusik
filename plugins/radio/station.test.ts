import { describe, it, expect } from 'vitest';
import { arrange, buildPool, emptyHistory, remember, breaksRun, tagNeighbours, seededRng } from './station';
import { Track, Artist } from '../../types';

const t = (id: string, artist: string, title = id): Track =>
  ({ id, title, artist, album: '', duration: '3:00', bitrate: '', format: '', liked: false, source: 'navidrome' });

describe('arrange', () => {
  it('drops repeats by id and by song across sources', () => {
    let h = remember(emptyHistory(), t('a', 'X', 'Song'));
    const r = arrange(h, [], [t('a', 'X', 'Song'), t('spotify:track:z', 'X', 'Song (Remastered)'), t('b', 'Y', 'Other')]);
    expect(r.picks.map(p => p.id)).toEqual(['b']);
  });

  it('never lets an artist run longer than two', () => {
    const incoming = [t('1', 'A'), t('2', 'A'), t('3', 'A'), t('4', 'A'), t('5', 'B'), t('6', 'C')];
    const r = arrange(emptyHistory(), [], incoming);
    const artists = r.picks.map(p => p.artist);
    expect(artists).toEqual(['A', 'A', 'B', 'A', 'A', 'C']);
    for (let i = 2; i < artists.length; i++) expect(artists[i] === artists[i - 1] && artists[i] === artists[i - 2]).toBe(false);
  });

  it('keeps blocked tracks deferred until another artist separates them', () => {
    const first = arrange(emptyHistory(), [], [t('1', 'A'), t('2', 'A'), t('3', 'A')]);
    expect(first.picks).toHaveLength(2);
    expect(first.deferred.map(d => d.id)).toEqual(['3']);
    const second = arrange(first.history, first.deferred, [t('4', 'B')]);
    expect(second.picks.map(p => p.id)).toEqual(['4', '3']);
    expect(second.deferred).toEqual([]);
  });

  it('counts the run across batches and featured credits by primary artist', () => {
    let h = remember(remember(emptyHistory(), t('1', 'A')), t('2', 'A, Guest'));
    expect(breaksRun(h, t('3', 'A'))).toBe(true);
    expect(breaksRun(h, t('3', 'Guest'))).toBe(false);
  });
});

describe('buildPool', () => {
  it('interleaves tracks, artists, the seed artist and direct picks without duplicates', () => {
    const pool = buildPool({
      similarTracks: Array.from({ length: 10 }, (_, i) => ({ artist: `T${i}`, title: `S${i}`, match: 1 - i / 10 })).concat([{ artist: 'T0', title: 'S0', match: 1 }]),
      similarArtists: [{ name: 'Seed', match: 1 }, ...Array.from({ length: 5 }, (_, i) => ({ name: `A${i}`, match: 1 - i / 5 }))],
      seedArtist: 'Seed',
      direct: [t('d1', 'Seed')],
    }, seededRng(1));
    const kinds = pool.map(c => c.kind);
    expect(kinds.filter(k => k === 'track')).toHaveLength(10);
    expect(pool.filter(c => c.kind === 'artist' && c.artist === 'Seed')).toHaveLength(4);
    expect(kinds.filter(k => k === 'direct')).toHaveLength(1);
    expect(kinds.slice(0, 3)).toEqual(['track', 'track', 'artist']);
  });

  it('varies with the seed but is deterministic for one', () => {
    const input = { similarTracks: Array.from({ length: 20 }, (_, i) => ({ artist: `T${i}`, title: 'x', match: 0.5 })), similarArtists: [], seedArtist: '' };
    const a = buildPool(input, seededRng(1)).map(c => (c as any).artist);
    expect(buildPool(input, seededRng(1)).map(c => (c as any).artist)).toEqual(a);
    expect(buildPool(input, seededRng(2)).map(c => (c as any).artist)).not.toEqual(a);
  });
});

describe('tagNeighbours', () => {
  const ar = (name: string, genre: string): Artist => ({ id: name, name, genre, albumCount: 1, cover: '', desc: '' });
  it('ranks library artists by shared tags', () => {
    const lib = [ar('Seed', 'Shoegaze, Dream Pop'), ar('Both', 'dream pop; shoegaze'), ar('One', 'Shoegaze'), ar('None', 'Metal')];
    expect(tagNeighbours('seed', lib).map(a => a.name)).toEqual(['Both', 'One']);
    expect(tagNeighbours('Missing', lib)).toEqual([]);
  });
});
