import { describe, it, expect, beforeEach } from 'vitest';
import {
  DEFAULT_HOME_LAYOUT, HomeLayout, PinnedItem, moveShelf, orderedShelves, toggleShelf, visibleShelves,
  parseHomeLayout, getHomeLayout, setHomeLayout, resetHomeLayoutCache, isShelfHidden, shelfStyle, setShelfStyle,
  pinItem, unpinItem, movePin, isPinned, pinFromItem, pinKindOf,
} from './homeLayout';
import type { ShelfId } from './discover';

const avail: ShelfId[] = ['jumpBackIn', 'topArtists', 'topTracks', 'heavyRotation'];

describe('home layout', () => {
  it('defaults to the available order', () => {
    expect(visibleShelves(avail, DEFAULT_HOME_LAYOUT)).toEqual(avail);
  });

  it('moves, hides and keeps unknown shelves at the end', () => {
    let l = moveShelf(avail, DEFAULT_HOME_LAYOUT, 'topTracks', -1);
    expect(orderedShelves(avail, l)).toEqual(['jumpBackIn', 'topTracks', 'topArtists', 'heavyRotation']);
    l = toggleShelf(l, 'jumpBackIn');
    expect(visibleShelves(avail, l)).toEqual(['topTracks', 'topArtists', 'heavyRotation']);
    // A source going offline keeps the rest in order; coming back restores it.
    expect(visibleShelves(['topArtists', 'topTracks'], l)).toEqual(['topTracks', 'topArtists']);
    expect(orderedShelves([...avail, 'randomPicks'], l).at(-1)).toEqual('randomPicks');
  });

  it('ignores moves past the ends', () => {
    expect(moveShelf(avail, DEFAULT_HOME_LAYOUT, 'jumpBackIn', -1)).toBe(DEFAULT_HOME_LAYOUT);
  });

  it('keeps the new shelves off until switched on, pinned on', () => {
    const all: ShelfId[] = ['pinned', ...avail, 'recentlyLiked', 'spotlight', 'decadePick'];
    expect(visibleShelves(all, DEFAULT_HOME_LAYOUT)).toEqual(['pinned', ...avail]);
    let l = toggleShelf(DEFAULT_HOME_LAYOUT, 'spotlight');
    expect(isShelfHidden(l, 'spotlight')).toBe(false);
    expect(l.hidden).toEqual([]);
    expect(visibleShelves(all, l)).toContain('spotlight');
    l = toggleShelf(l, 'spotlight');
    expect(isShelfHidden(l, 'spotlight')).toBe(true);
    expect(isShelfHidden(toggleShelf(DEFAULT_HOME_LAYOUT, 'pinned'), 'pinned')).toBe(true);
  });
});

describe('saved layout migration', () => {
  it('reads the old { order, hidden, hero } shape with defaults for the rest', () => {
    const l = parseHomeLayout({ order: ['topTracks'], hidden: ['jumpBackIn'], hero: false });
    expect(l).toEqual({ ...DEFAULT_HOME_LAYOUT, order: ['topTracks'], hidden: ['jumpBackIn'], heroSource: 'off' });
    expect(parseHomeLayout({ hero: true }).heroSource).toBe('new');
    expect(parseHomeLayout({ hero: false, heroSource: 'random' }).heroSource).toBe('random');
  });

  it('survives junk', () => {
    for (const junk of [null, 42, 'x', [], { order: 'no', shelf: [], pins: {}, decade: 1995, density: 'huge', heroSource: 'moon' }]) {
      expect(parseHomeLayout(junk)).toEqual(DEFAULT_HOME_LAYOUT);
    }
  });

  it('keeps valid styles and pins, drops broken ones', () => {
    const l = parseHomeLayout({
      shelf: { topArtists: { rows: 2, size: 'small' }, jumpBackIn: { rows: 3, size: 'huge' }, bad: 7 },
      pins: [
        { kind: 'album', id: 'a1', title: 'A', cover: 'c', source: 'spotify' },
        { kind: 'album', id: 'a1', title: 'dup' },
        { kind: 'track', id: 't1', title: 'T' },
        { kind: 'artist', title: 'no id' },
        { kind: 'playlist', id: 'p1', source: 'bogus' },
      ],
      decade: 1990, density: 'compact', greeting: false, sourcesLine: false,
    });
    expect(l.shelf).toEqual({ topArtists: { rows: 2, size: 'small' }, jumpBackIn: {} });
    expect(l.pins.map(p => `${p.kind}:${p.id}`)).toEqual(['album:a1', 'playlist:p1']);
    expect(l.pins[1]).toEqual({ kind: 'playlist', id: 'p1', title: '', subtitle: undefined, artistId: undefined, cover: undefined, source: undefined });
    expect([l.decade, l.density, l.greeting, l.sourcesLine]).toEqual([1990, 'compact', false, false]);
  });

  it('round-trips through localStorage', () => {
    const store = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    try {
      store.set('gutemusik.homeLayout', JSON.stringify({ order: ['topTracks'], hidden: [], hero: true }));
      resetHomeLayoutCache();
      expect(getHomeLayout().heroSource).toBe('new');
      const next: HomeLayout = { ...getHomeLayout(), density: 'compact', shown: ['spotlight'] };
      setHomeLayout(next);
      resetHomeLayoutCache();
      expect(getHomeLayout()).toEqual(next);
      store.set('gutemusik.homeLayout', '{not json');
      resetHomeLayoutCache();
      expect(getHomeLayout()).toEqual(DEFAULT_HOME_LAYOUT);
    } finally {
      delete (globalThis as any).localStorage;
      resetHomeLayoutCache();
    }
  });
});

describe('shelf size', () => {
  it('defaults to one large row, two for track lists, and patches per shelf', () => {
    expect(shelfStyle(DEFAULT_HOME_LAYOUT, 'jumpBackIn')).toEqual({ rows: 1, size: 'large' });
    expect(shelfStyle(DEFAULT_HOME_LAYOUT, 'topTracks', 'track')).toEqual({ rows: 2, size: 'large' });
    let l = setShelfStyle(DEFAULT_HOME_LAYOUT, 'jumpBackIn', { rows: 2 });
    l = setShelfStyle(l, 'jumpBackIn', { size: 'small' });
    expect(shelfStyle(l, 'jumpBackIn')).toEqual({ rows: 2, size: 'small' });
    expect(shelfStyle(l, 'topArtists')).toEqual({ rows: 1, size: 'large' });
  });
});

describe('pins', () => {
  const pin = (id: string, kind: PinnedItem['kind'] = 'album'): PinnedItem => ({ kind, id, title: id });

  it('keeps pin order, ignores repeats, unpins and reorders', () => {
    let l = pinItem(DEFAULT_HOME_LAYOUT, pin('a'));
    l = pinItem(l, pin('b', 'artist'));
    l = pinItem(l, pin('c', 'playlist'));
    expect(pinItem(l, pin('a'))).toBe(l);
    // Same id, different kind, is a different pin.
    expect(pinItem(l, pin('a', 'artist')).pins).toHaveLength(4);
    expect(l.pins.map(p => p.id)).toEqual(['a', 'b', 'c']);
    l = movePin(l, 2, -1);
    expect(l.pins.map(p => p.id)).toEqual(['a', 'c', 'b']);
    expect(movePin(l, 0, -1)).toBe(l);
    expect(movePin(l, 2, 1)).toBe(l);
    l = unpinItem(l, 'playlist', 'c');
    expect(l.pins.map(p => p.id)).toEqual(['a', 'b']);
    expect(isPinned(l, 'artist', 'b')).toBe(true);
    expect(isPinned(l, 'album', 'b')).toBe(false);
  });

  it('stores only what a tile needs', () => {
    const album = { id: 'spotify:album:x', title: 'X', artist: 'Low', artistId: 'spotify:artist:l', cover: 'u', source: 'spotify', trackCount: 10, alternates: [] };
    expect(pinFromItem(album, 'album')).toEqual({ kind: 'album', id: 'spotify:album:x', title: 'X', subtitle: 'Low', artistId: 'spotify:artist:l', cover: 'u', source: 'spotify' });
    expect(pinFromItem({ id: 'ar', name: 'Low', genre: 'slowcore', cover: 'p' }, 'artist'))
      .toEqual({ kind: 'artist', id: 'ar', title: 'Low', subtitle: 'slowcore', cover: 'p', source: undefined });
    expect(pinFromItem({ id: 'pl', title: 'Mix', count: 12, cover: 'c', source: 'navidrome' }, 'playlist')?.subtitle).toBe('12 tracks');
    expect(pinFromItem({ title: 'no id' }, 'album')).toBeNull();
  });

  it('maps context-menu types to pin kinds', () => {
    expect(['Album', 'Artist', 'Playlist', 'Track', 'Queue Item'].map(pinKindOf)).toEqual(['album', 'artist', 'playlist', null, null]);
  });
});
