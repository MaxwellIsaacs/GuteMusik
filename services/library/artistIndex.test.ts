import { describe, expect, it } from 'vitest';
import { Artist } from '../../types';
import {
  albumCountLabel, artistInitials, buildRows, columnsFor, filterArtists, headerRowOf, indexLetter,
  layoutRows, letterAt, sectionsOf, sortArtists, visibleRange,
} from './artistIndex';

const artist = (name: string, extra: Partial<Artist> = {}): Artist => ({
  id: name, name, genre: '', albumCount: 1, cover: '', desc: '', source: 'navidrome', ...extra,
});

describe('indexLetter', () => {
  it('uses the first letter, folds accents, puts digits and symbols under #', () => {
    expect(indexLetter('radiohead')).toBe('R');
    expect(indexLetter('Émilie Simon')).toBe('E');
    expect(indexLetter('2Pac')).toBe('#');
    expect(indexLetter('!!!')).toBe('#');
    expect(indexLetter('')).toBe('#');
  });
});

describe('artistInitials', () => {
  it('takes up to two word initials and drops a leading The', () => {
    expect(artistInitials('Daft Punk')).toBe('DP');
    expect(artistInitials('Radiohead')).toBe('R');
    expect(artistInitials('The Cure')).toBe('C');
    expect(artistInitials('Crosby, Stills & Nash')).toBe('CS');
    expect(artistInitials('???')).toBe('·');
  });
});

describe('filterArtists', () => {
  const list = [
    artist('Nav'),
    artist('Spot', { source: 'spotify' }),
    artist('Both', { alternates: [{ source: 'spotify', id: 'spotify:artist:x' }] }),
  ];
  it('matches the own source or a merged alternate', () => {
    expect(filterArtists(list, 'all').map(a => a.name)).toEqual(['Nav', 'Spot', 'Both']);
    expect(filterArtists(list, 'navidrome').map(a => a.name)).toEqual(['Nav', 'Both']);
    expect(filterArtists(list, 'spotify').map(a => a.name)).toEqual(['Spot', 'Both']);
  });
});

describe('sortArtists', () => {
  const list = [artist('beta'), artist('2Pac'), artist('Alpha', { albumCount: 3 }), artist('Ámbar'), artist('Zed', { albumCount: 3 })];
  it('A-Z sorts by name case/accent-insensitively with # last', () => {
    expect(sortArtists(list, 'az').map(a => a.name)).toEqual(['Alpha', 'Ámbar', 'beta', 'Zed', '2Pac']);
  });
  it('Most albums sorts by album count, then name', () => {
    expect(sortArtists(list, 'albums').map(a => a.name)).toEqual(['Alpha', 'Zed', '2Pac', 'Ámbar', 'beta']);
  });
  it('does not mutate the input', () => {
    const copy = list.slice();
    sortArtists(list, 'az');
    expect(list).toEqual(copy);
  });
});

describe('buildRows + layout', () => {
  const sorted = sortArtists(['A1', 'A2', 'A3', 'B1', '9x'].map(n => artist(n)), 'az');
  it('A-Z: a header per letter, then tile rows chunked by columns', () => {
    const rows = buildRows(sorted, 'az', 2);
    expect(rows.map(r => r.kind === 'header' ? `h:${r.letter}:${r.count}` : r.items.map(a => a.name).join(','))).toEqual([
      'h:A:3', 'A1,A2', 'A3', 'h:B:1', 'B1', 'h:#:1', '9x',
    ]);
  });
  it('other sorts have no headers', () => {
    const rows = buildRows(sorted, 'albums', 4);
    expect(rows.every(r => r.kind === 'tiles')).toBe(true);
    expect(rows.map(r => r.kind === 'tiles' ? r.items.length : 0)).toEqual([4, 1]);
  });
  it('lays rows out by kind and finds the visible window and current letter', () => {
    const rows = buildRows(sorted, 'az', 2);
    const layout = layoutRows(rows, 200, 50);
    expect(layout.tops).toEqual([0, 50, 250, 450, 500, 700, 750]);
    expect(layout.total).toBe(950);
    expect(visibleRange(layout, 0, 300, 0)).toEqual({ start: 0, end: 3 });
    expect(visibleRange(layout, 460, 100, 0)).toEqual({ start: 3, end: 5 });
    expect(visibleRange(layout, 5000, 100, 0)).toEqual({ start: 6, end: 7 });
    expect(letterAt(rows, layout, 0)).toBe('A');
    expect(letterAt(rows, layout, 480)).toBe('B');
    expect(letterAt(rows, layout, 900)).toBe('#');
    expect(headerRowOf(rows, 'B')).toBe(3);
    expect(headerRowOf(rows, 'Q')).toBe(-1);
  });
  it('adds the section gap before every header but the first, and spans sections', () => {
    const rows = buildRows(sorted, 'az', 2);
    const layout = layoutRows(rows, 200, 50, 10);
    expect(layout.tops).toEqual([0, 50, 250, 460, 510, 720, 770]);
    expect(layout.total).toBe(970);
    expect(sectionsOf(rows, layout)).toEqual([
      { letter: 'A', header: 0, end: 3, top: 0, bottom: 450 },
      { letter: 'B', header: 3, end: 5, top: 460, bottom: 710 },
      { letter: '#', header: 5, end: 7, top: 720, bottom: 970 },
    ]);
    expect(sectionsOf(buildRows(sorted, 'albums', 2), layoutRows([], 200, 50))).toEqual([]);
  });
  it('empty input has no rows', () => {
    expect(buildRows([], 'az', 4)).toEqual([]);
    expect(visibleRange(layoutRows([], 200, 50), 0, 500, 100)).toEqual({ start: 0, end: 0 });
  });
});

describe('columnsFor / albumCountLabel', () => {
  it('fits as many min-width tiles as the width allows, at least two', () => {
    expect(columnsFor(1000, 160, 24)).toBe(5);
    expect(columnsFor(100, 160, 24)).toBe(2);
    expect(columnsFor(0, 160, 24)).toBe(1);
  });
  it('labels album counts and hides zero', () => {
    expect(albumCountLabel(3)).toBe('3 ALBUMS');
    expect(albumCountLabel(1)).toBe('1 ALBUM');
    expect(albumCountLabel(0)).toBe('');
  });
});
