import { describe, it, expect } from 'vitest';
import {
  recentlyPlayedAlbums, topArtists, topTracks, newReleases, releaseDay, cutoffDay,
  recentReleases, pickReleaseArtists, interleaveAlbums, dedupeAlbums, shelvesFor,
  loadDiscover, isStale, STALE_MS, RELEASE_ARTISTS, Shelves, ShelfId,
  likedSpotifyTracks, mergeLiked, missingShelves, revalidateShelves, getCached, putCached,
} from './discover';
import { Album, Artist } from '../types';

const artist = (id: string, name: string) => ({ id, name, uri: `spotify:artist:${id}` });
const album = (id: string, name: string, date: string, by = artist('a1', 'Low')) => ({
  id, name, uri: `spotify:album:${id}`, release_date: date, total_tracks: 10,
  artists: [by], images: [{ url: `https://i/${id}.jpg` }],
});
const track = (id: string, alb: ReturnType<typeof album>) => ({
  id, name: `T${id}`, uri: `spotify:track:${id}`, duration_ms: 185000, artists: alb.artists, album: alb,
});
const ndAlbum = (id: string, title: string, artistName = 'Someone'): Album => ({
  id, title, artist: artistName, trackCount: 8, size: 'medium', cover: '', source: 'navidrome',
});

describe('discover mapping', () => {
  it('recently played → albums, most recent first, once each', () => {
    const a = album('x', 'Things We Lost', '2001-01-01');
    const b = album('y', 'Double Negative', '2018-09-14');
    const res = { items: [{ track: track('1', a) }, { track: track('2', b) }, { track: track('3', a) }, { track: null }] };
    expect(recentlyPlayedAlbums(res).map(x => x.id)).toEqual(['spotify:album:x', 'spotify:album:y']);
    expect(recentlyPlayedAlbums(null)).toEqual([]);
  });

  it('maps top artists and tracks, dropping local files', () => {
    const a = album('x', 'A', '2020');
    expect(topArtists({ items: [{ ...artist('a1', 'Low'), images: [{ url: 'p' }] }, null] })
      .map(x => [x.id, x.cover])).toEqual([['spotify:artist:a1', 'p']]);
    const tracks = topTracks({ items: [track('1', a), { ...track('2', a), is_local: true }] });
    expect(tracks.map(t => [t.id, t.duration, t.source])).toEqual([['spotify:track:1', '3:05', 'spotify']]);
  });

  it('maps new releases from albums.items', () => {
    expect(newReleases({ albums: { items: [album('n', 'New', '2026-11-01')] } })[0].id).toBe('spotify:album:n');
    expect(newReleases({})).toEqual([]);
  });

  it('normalizes release dates of any precision', () => {
    expect(releaseDay('2024')).toBe('2024-01-01');
    expect(releaseDay('2024-05')).toBe('2024-05-01');
    expect(releaseDay('2024-05-17')).toBe('2024-05-17');
    expect(releaseDay('0000')).toBe('0000-01-01');
    expect(releaseDay(undefined)).toBeNull();
    expect(releaseDay('soon')).toBeNull();
    expect(cutoffDay(new Date('2026-11-25T12:00:00Z'), 6)).toBe('2026-05-25');
  });

  it('keeps releases after the cutoff, newest first, deduped across artists', () => {
    const feat = artist('a2', 'Guest');
    const raw = [
      album('old', 'Old', '2025-01-01'),
      album('mid', 'Mid', '2026-07'),
      album('new', 'New Single', '2026-11-20'),
      album('new', 'New Single', '2026-11-20', feat),
      album('yr', 'Year Only', '2026'),
    ];
    const out = recentReleases(raw, '2026-05-25', 10);
    expect(out.map(a => a.title)).toEqual(['New Single', 'Mid']);
    expect(recentReleases(raw, '2026-05-25', 1)).toHaveLength(1);
  });

  it('picks top artists first, then followed, by Spotify id, unique', () => {
    const sp = (id: string): Artist => ({ id: `spotify:artist:${id}`, name: id, genre: '', albumCount: 0, cover: '', desc: '', source: 'spotify' });
    const merged: Artist = { id: 'nd-7', name: 'Merged', genre: '', albumCount: 3, cover: '', desc: '', source: 'navidrome', alternates: [{ source: 'spotify', id: 'spotify:artist:m' }] };
    const localOnly: Artist = { id: 'nd-8', name: 'Local', genre: '', albumCount: 1, cover: '', desc: '', source: 'navidrome' };
    expect(pickReleaseArtists([sp('a'), sp('b')], [sp('b'), localOnly, merged, sp('c')], 3)).toEqual(['a', 'b', 'm']);
  });

  it('interleaves two sources and dedupes the same album across them', () => {
    const s: Album[] = [
      { ...ndAlbum('spotify:album:1', 'Blue'), artist: 'Joni', source: 'spotify' },
      { ...ndAlbum('spotify:album:2', 'Court and Spark'), artist: 'Joni', source: 'spotify' },
    ];
    const n = [ndAlbum('n1', 'Blue (Remastered)', 'Joni'), ndAlbum('n2', 'Hejira', 'Joni')];
    expect(interleaveAlbums(s, n, 10).map(a => a.id)).toEqual(['spotify:album:1', 'spotify:album:2', 'n2']);
    expect(interleaveAlbums(s, n, 2)).toHaveLength(2);
    expect(dedupeAlbums([s[0], s[0]])).toHaveLength(1);
  });

  it('lists only the shelves the connected sources can fill', () => {
    expect(shelvesFor(false, false)).toEqual([]);
    expect(shelvesFor(false, true)).toEqual([
      'jumpBackIn', 'heavyRotation', 'recentlyAdded', 'randomPicks', 'recentlyLiked', 'spotlight', 'decadePick',
    ]);
    expect(shelvesFor(true, false)).toContain('newFromArtists');
    expect(shelvesFor(true, false)).not.toContain('randomPicks');
    // Pinned leads, and only exists once something is pinned (with or without a source).
    expect(shelvesFor(false, false, true)).toEqual(['pinned']);
    expect(shelvesFor(true, true, true)[0]).toBe('pinned');
    expect(shelvesFor(true, true)).not.toContain('pinned');
  });

  it('treats missing or old cache entries as stale', () => {
    expect(isStale(undefined)).toBe(true);
    expect(isStale({ shelves: {}, at: 1000 }, 1000 + STALE_MS - 1)).toBe(false);
    expect(isStale({ shelves: {}, at: 1000 }, 1000 + STALE_MS + 1)).toBe(true);
  });
});

describe('loadDiscover', () => {
  it('bounds Spotify requests, survives failures and fills every shelf', async () => {
    const paths: string[] = [];
    const tops = Array.from({ length: 15 }, (_, i) => artist(`t${i}`, `Top ${i}`));
    const call = async (path: string) => {
      paths.push(path);
      if (path.startsWith('/me/player/recently-played')) return { items: [{ track: track('1', album('r', 'R', '2020')) }] };
      if (path.startsWith('/me/top/artists')) return { items: tops };
      if (path.startsWith('/me/top/tracks')) throw new Error('HTTP 500');
      if (path.startsWith('/browse/new-releases')) return { albums: { items: [album('n', 'N', '2026-11-01')] } };
      if (path.startsWith('/artists/t0/')) return { items: [album('fresh', 'Fresh', '2026-10-01'), album('stale', 'Stale', '2019')] };
      return { items: [] };
    };
    const got: Partial<Shelves> = {};
    await loadDiscover(
      { spotify: call, navidrome: null, followed: [], now: new Date('2026-11-25T00:00:00Z') },
      (id: ShelfId, items) => { (got as any)[id] = items; },
    );
    expect(paths.filter(p => p.startsWith('/artists/'))).toHaveLength(RELEASE_ARTISTS);
    expect(paths).toHaveLength(5 + RELEASE_ARTISTS);
    expect(got.topTracks).toEqual([]);
    expect(got.jumpBackIn?.map(a => a.id)).toEqual(['spotify:album:r']);
    expect(got.newFromArtists?.map(a => a.id)).toEqual(['spotify:album:fresh']);
    expect(got.newReleases).toHaveLength(1);
    expect(got.heavyRotation).toBeUndefined();
  });

  it('fills Navidrome shelves with four list calls', async () => {
    const types: string[] = [];
    const nd = {
      getAlbumList: async (type: string) => { types.push(type); return [ndAlbum(`${type}-1`, type)]; },
      getStarredSongsDated: async () => { types.push('starred2'); return []; },
    } as any;
    const got: Partial<Shelves> = {};
    await loadDiscover({ spotify: null, navidrome: nd, followed: [] }, (id: ShelfId, items) => { (got as any)[id] = items; });
    expect(types.sort()).toEqual(['frequent', 'newest', 'random', 'recent', 'starred2']);
    expect(got.jumpBackIn?.[0].id).toBe('recent-1');
    expect(got.randomPicks?.[0].source).toBe('navidrome');
    expect(got.topArtists).toBeUndefined();
  });
});

const liked = (id: string, at: string, source: 'spotify' | 'navidrome' = 'navidrome') => ({
  track: { id, title: id, artist: 'A', album: 'B', duration: '1:00', bitrate: '', format: '', liked: true, source },
  at,
});

describe('recently liked', () => {
  it('maps /me/tracks with like times, dropping local files', () => {
    const a = album('x', 'X', '2001');
    const res = { items: [
      { added_at: '2026-11-20T10:00:00Z', track: track('1', a) },
      { added_at: '2026-11-19T10:00:00Z', track: { ...track('2', a), is_local: true } },
      { added_at: '2026-11-18T10:00:00Z', track: null },
    ] };
    const out = likedSpotifyTracks(res);
    expect(out.map(x => x.track.id)).toEqual(['spotify:track:1']);
    expect(out[0].track.liked).toBe(true);
    expect(out[0].at).toBe('2026-11-20T10:00:00Z');
  });

  it('merges both sources newest first, undated last, once per id', () => {
    const sp = [liked('s1', '2026-11-20T10:00:00Z', 'spotify'), liked('s2', '2026-11-01T00:00:00Z', 'spotify')];
    const nd = [liked('n1', '2026-11-10T00:00:00Z'), liked('n0', ''), liked('s1', '2020-01-01T00:00:00Z')];
    expect(mergeLiked([sp, nd], 10).map(t => t.id)).toEqual(['s1', 'n1', 's2', 'n0']);
    expect(mergeLiked([sp, nd], 2)).toHaveLength(2);
  });
});

describe('request budget for visible shelves', () => {
  it('fetches only the shelves asked for', async () => {
    const paths: string[] = [];
    const call = async (path: string) => { paths.push(path); return { items: [] }; };
    const got: Partial<Shelves> = {};
    await loadDiscover(
      { spotify: call, navidrome: null, followed: [], only: ['topTracks', 'recentlyLiked'] },
      (id: ShelfId, items) => { (got as any)[id] = items; },
    );
    expect(paths.map(p => p.split('?')[0]).sort()).toEqual(['/me/top/tracks', '/me/tracks']);
    expect(Object.keys(got).sort()).toEqual(['recentlyLiked', 'topTracks']);
  });

  it('lists the wanted fetched shelves a cache entry lacks', () => {
    const entry = { shelves: { jumpBackIn: [] }, at: 1 };
    expect(missingShelves(entry, ['jumpBackIn', 'recentlyLiked', 'spotlight', 'pinned'])).toEqual(['recentlyLiked']);
    expect(missingShelves(undefined, ['topTracks'])).toEqual(['topTracks']);
  });

  it('tops up a missing shelf without refreshing the entry age', async () => {
    const key = 'test|topup';
    putCached(key, { shelves: { jumpBackIn: [] }, at: 1234 });
    const paths: string[] = [];
    const call = async (path: string) => { paths.push(path); return { items: [] }; };
    await revalidateShelves(key, { spotify: call, navidrome: null, followed: [] }, ['newReleases'], false);
    expect(paths.map(p => p.split('?')[0])).toEqual(['/browse/new-releases']);
    expect(getCached(key)?.at).toBe(1234);
    expect(getCached(key)?.shelves.newReleases).toEqual([]);
    expect(getCached(key)?.shelves.jumpBackIn).toEqual([]);
  });

  it('does not start a second request for a shelf already in flight', async () => {
    const key = 'test|inflight';
    let calls = 0;
    const call = async () => { calls++; await new Promise(r => setTimeout(r, 5)); return { items: [] }; };
    const deps = { spotify: call, navidrome: null, followed: [] };
    await Promise.all([revalidateShelves(key, deps, ['newReleases']), revalidateShelves(key, deps, ['newReleases'])]);
    expect(calls).toBe(1);
  });
});
