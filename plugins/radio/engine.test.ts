import { describe, it, expect } from 'vitest';
import { RadioEngine, RadioDeps } from './engine';
import { seededRng, SimilarArtist, SimilarTrack } from './station';
import { primaryArtist } from './match';
import { Track, Artist } from '../../types';

const t = (id: string, artist: string, title: string): Track =>
  ({ id, title, artist, album: '', duration: '3:00', bitrate: '', format: '', liked: false, source: id.startsWith('spotify:') ? 'spotify' : 'navidrome' });

// A small merged library: Navidrome has some songs, Spotify others (and one duplicate).
const catalog: Track[] = [
  t('n-seed1', 'Slowdive', 'Alison'), t('n-seed2', 'Slowdive', 'When the Sun Hits'), t('n-seed3', 'Slowdive', 'Souvlaki Space Station'),
  t('n-ride1', 'Ride', 'Vapour Trail'), t('spotify:track:ride1', 'Ride', 'Vapour Trail'), t('n-ride2', 'Ride', 'Dreams Burn Down'),
  t('spotify:track:mbv1', 'My Bloody Valentine', 'Sometimes'), t('spotify:track:mbv2', 'My Bloody Valentine', 'Only Shallow'),
  t('n-lush1', 'Lush', 'De-Luxe'), t('n-lush2', 'Lush', 'Sweetness and Light'),
  t('n-cocteau1', 'Cocteau Twins', 'Heaven or Las Vegas'), t('spotify:track:ct2', 'Cocteau Twins', 'Cherry-Coloured Funk'),
  t('n-ch1', 'Chapterhouse', 'Pearl'), t('n-jt1', 'Jesus and Mary Chain', 'Just Like Honey'),
];

const simTracks: SimilarTrack[] = [
  { artist: 'Ride', title: 'Vapour Trail', match: 1 },
  { artist: 'My Bloody Valentine', title: 'Sometimes', match: 0.9 },
  { artist: 'Nobody Has This', title: 'Missing Song', match: 0.85 },
  { artist: 'Lush', title: 'De-Luxe', match: 0.8 },
  { artist: 'Cocteau Twins', title: 'Heaven or Las Vegas', match: 0.7 },
];
const simArtists: SimilarArtist[] = [
  { name: 'Chapterhouse', match: 0.9 }, { name: 'Jesus and Mary Chain', match: 0.8 }, { name: 'Lush', match: 0.6 },
];

function deps(over: Partial<RadioDeps> = {}): RadioDeps & { searches: string[] } {
  const searches: string[] = [];
  return {
    searches,
    similarTracks: async () => simTracks,
    similarArtists: async () => simArtists,
    hasLastfm: async () => true,
    searchSongs: async (q) => {
      searches.push(q);
      const words = q.toLowerCase().split(/\s+/);
      return catalog.filter(c => words.some(w => `${c.artist} ${c.title}`.toLowerCase().includes(w)));
    },
    albumTracks: async () => [],
    libraryArtists: () => [],
    playable: () => true,
    rng: seededRng(7),
    ...over,
  };
}

function noRunsOver2(tracks: Track[]) {
  const a = tracks.map(primaryArtist);
  for (let i = 2; i < a.length; i++) expect(a[i] === a[i - 1] && a[i] === a[i - 2]).toBe(false);
}

describe('RadioEngine', () => {
  it('starts from a track and picks similar songs, Navidrome copies first, no repeats', async () => {
    const e = new RadioEngine(deps());
    const r = await e.start({ kind: 'track', track: catalog[0] });
    expect(r).not.toBeNull();
    expect(r!.first.id).toBe('n-seed1');
    const ids = r!.picks.map(p => p.id);
    expect(ids).toContain('n-ride1');
    expect(ids).not.toContain('spotify:track:ride1');
    expect(ids).toContain('spotify:track:mbv1');
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain('n-seed1');
    noRunsOver2([r!.first, ...r!.picks]);
    expect(e.getSnapshot()).toMatchObject({ status: 'playing', mode: 'lastfm' });
    expect(e.isStationTrack(ids[0])).toBe(true);
  });

  it('skips unplayable tracks (e.g. Spotify signed out)', async () => {
    const e = new RadioEngine(deps({ playable: x => x.source !== 'spotify' }));
    const r = await e.start({ kind: 'track', track: catalog[0] });
    expect(r!.picks.every(p => p.source === 'navidrome')).toBe(true);
    expect(r!.picks.length).toBeGreaterThan(3);
  });

  it('keeps topping up without repeats while fresh matches last, then never runs dry', async () => {
    const e = new RadioEngine(deps());
    const r = await e.start({ kind: 'track', track: catalog[0] });
    const all = [r!.first, ...r!.picks];
    for (let i = 0; i < 3; i++) all.push(...await e.more(10));
    // Every distinct song in the catalog is used before anything repeats.
    const distinct = new Set(catalog.map(x => `${primaryArtist(x)}|${x.title.toLowerCase()}`)).size;
    const keys = all.map(x => `${primaryArtist(x)}|${x.title.toLowerCase()}`);
    expect(new Set(keys.slice(0, distinct)).size).toBe(Math.min(distinct, keys.length));
    // Past that, every fill still hands out picks (relaxed repeats).
    for (let i = 0; i < 20; i++) expect((await e.more(5)).length).toBeGreaterThanOrEqual(3);
    expect(e.getSnapshot().widened).toBe('library');
  });

  it('starts from an artist with one of their songs', async () => {
    const e = new RadioEngine(deps());
    const r = await e.start({ kind: 'artist', artist: { id: 'x', name: 'Slowdive', genre: 'Shoegaze', albumCount: 1, cover: '', desc: '' } });
    expect(r!.first.artist).toBe('Slowdive');
  });

  it('starts from an album with its first playable track', async () => {
    const e = new RadioEngine(deps({ albumTracks: async () => [catalog[1], catalog[2]] }));
    const r = await e.start({ kind: 'album', album: { id: 'al', title: 'Souvlaki', artist: 'Slowdive', trackCount: 2, size: 'medium', cover: '' } });
    expect(r!.first.id).toBe('n-seed2');
  });

  it('falls back to same artist + shared library tags without Last.fm', async () => {
    const lib: Artist[] = [
      { id: '1', name: 'Slowdive', genre: 'Shoegaze', albumCount: 1, cover: '', desc: '' },
      { id: '2', name: 'Lush', genre: 'Shoegaze; Dream Pop', albumCount: 1, cover: '', desc: '' },
      { id: '3', name: 'Chapterhouse', genre: 'shoegaze', albumCount: 1, cover: '', desc: '' },
      { id: '4', name: 'Metallica', genre: 'Metal', albumCount: 1, cover: '', desc: '' },
    ];
    const d = deps({ hasLastfm: async () => false, libraryArtists: () => lib });
    let called = false;
    d.similarTracks = async () => { called = true; return []; };
    const e = new RadioEngine(d);
    const r = await e.start({ kind: 'track', track: catalog[0] });
    expect(called).toBe(false);
    expect(e.getSnapshot().mode).toBe('library');
    const artists = new Set(r!.picks.map(p => p.artist));
    expect([...artists].every(a => ['Slowdive', 'Lush', 'Chapterhouse'].includes(a))).toBe(true);
    expect(artists.has('Lush')).toBe(true);
  });

  it('reports an empty station when nothing is playable', async () => {
    const e = new RadioEngine(deps({ playable: () => false }));
    expect(await e.start({ kind: 'track', track: catalog[0] })).toBeNull();
    expect(e.getSnapshot().status).toBe('empty');
  });

  it('a newer start cancels an older one', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const d = deps();
    const slow = { ...d, similarTracks: async () => { await gate; return simTracks; } };
    const e = new RadioEngine(slow);
    const first = e.start({ kind: 'track', track: catalog[0] });
    e.setDeps(d);
    const second = e.start({ kind: 'track', track: catalog[3] });
    release();
    expect(await first).toBeNull();
    expect((await second)!.first.id).toBe('n-ride1');
  });
});

// ─── Never stops ──────────────────────────────────────────────

const A = (id: string, name: string, genre: string): Artist => ({ id, name, genre, albumCount: 1, cover: '', desc: '' });

describe('RadioEngine: never runs dry', () => {
  const lib: Artist[] = [
    A('1', 'Slowdive', 'Shoegaze'), A('2', 'Lush', 'Shoegaze; Dream Pop'), A('3', 'Chapterhouse', 'shoegaze'),
    A('4', 'Metallica', 'Metal'), A('5', 'Cocteau Twins', 'Dream Pop'),
  ];
  const wide: Track[] = [...catalog, t('n-met1', 'Metallica', 'One'), t('n-met2', 'Metallica', 'Fade to Black'), t('n-met3', 'Metallica', 'Orion')];
  const searchWide = async (q: string) => {
    const words = q.toLowerCase().split(/\s+/);
    return wide.filter(c => words.some(w => `${c.artist} ${c.title}`.toLowerCase().includes(w)));
  };

  it('widens in stages: similar of recent picks, then shared genre, then random library', async () => {
    const stages: string[] = [];
    const picksAtStage: Record<string, string[]> = {};
    const e = new RadioEngine(deps({
      // Last.fm only knows the seed; recent picks have no neighbours.
      similarTracks: async (artist) => (artist === 'Slowdive' ? simTracks.slice(0, 2) : []),
      similarArtists: async (artist) => (artist === 'Slowdive' ? [{ name: 'Ride', match: 1 }] : []),
      libraryArtists: () => lib,
      searchSongs: searchWide,
    }));
    e.subscribe(() => { const w = e.getSnapshot().widened; if (w && stages[stages.length - 1] !== w) stages.push(w); });
    const r = await e.start({ kind: 'track', track: catalog[0] });
    const all = [r!.first, ...r!.picks];
    for (let i = 0; i < 6; i++) {
      const got = await e.more(5);
      expect(got.length).toBeGreaterThanOrEqual(3);
      const at = e.getSnapshot().widened ?? 'seed';
      (picksAtStage[at] ??= []).push(...got.map(g => g.artist));
      all.push(...got);
    }
    expect(stages).toEqual(['similar', 'genre', 'library']);
    // Metallica shares no tag with anything played: it only comes in from the random library stage.
    const firstMetal = all.findIndex(x => x.artist === 'Metallica');
    expect(firstMetal).toBeGreaterThan(0);
    expect(picksAtStage.library ?? []).toContain('Metallica');
    // Genre stage brings tag neighbours of recent picks (Dream Pop via Lush: Cocteau Twins).
    expect(all.some(x => x.artist === 'Cocteau Twins')).toBe(true);
  });

  it('relaxes the artist-run rule before stopping, then repeats least recently played', async () => {
    const only = [t('a1', 'Solo', 'One'), t('a2', 'Solo', 'Two'), t('a3', 'Solo', 'Three'), t('a4', 'Solo', 'Four')];
    const e = new RadioEngine(deps({
      hasLastfm: async () => false,
      libraryArtists: () => [A('s', 'Solo', 'Folk')],
      searchSongs: async () => only,
    }));
    const r = await e.start({ kind: 'track', track: only[0] });
    const all = [r!.first, ...r!.picks];
    // Only one artist exists: the run limit has to give way to keep playing.
    expect(all.map(x => x.id).sort()).toEqual(['a1', 'a2', 'a3', 'a4']);
    for (let i = 0; i < 10; i++) {
      const got = await e.more(3);
      expect(got.length).toBe(3);
      all.push(...got);
    }
    // Repeats rotate: the least recently played comes back first, never the last two again straight away.
    for (let i = 4; i < all.length; i++) expect(all.slice(Math.max(0, i - 2), i).map(x => x.id)).not.toContain(all[i].id);
  });

  it('keeps going when every lookup fails (sources offline) and skips failed tracks', async () => {
    let offline = false;
    const e = new RadioEngine(deps({
      searchSongs: async (q) => { if (offline) throw new Error('offline'); return searchWide(q); },
      similarTracks: async () => { if (offline) throw new Error('offline'); return simTracks; },
      similarArtists: async () => { if (offline) throw new Error('offline'); return simArtists; },
    }));
    const r = await e.start({ kind: 'track', track: catalog[0] });
    offline = true;
    const bad = r!.picks[0].id;
    e.markFailed(bad);
    for (let i = 0; i < 10; i++) {
      const got = await e.more(4);
      expect(got.length).toBeGreaterThanOrEqual(3);
      expect(got.map(g => g.id)).not.toContain(bad);
    }
  });

  it('nextPick hands out a track at once from tracks already seen, and nothing once stopped', async () => {
    const e = new RadioEngine(deps({ libraryArtists: () => lib, searchSongs: searchWide }));
    await e.start({ kind: 'artist', artist: lib[0] });
    const p = await e.nextPick();
    expect(p).not.toBeNull();
    expect(e.isStationTrack(p!.id)).toBe(true);
    expect(e.getSnapshot().issued).toContain(p!.id);
    e.stop();
    expect(await e.nextPick()).toBeNull();
  });

  it('a playing track seed opens the station even if the playable check disagrees', async () => {
    const e = new RadioEngine(deps({ playable: x => x.id !== 'n-seed1' }));
    const r = await e.start({ kind: 'track', track: catalog[0] }, { playingId: 'n-seed1' });
    expect(r!.first.id).toBe('n-seed1');
  });
});
