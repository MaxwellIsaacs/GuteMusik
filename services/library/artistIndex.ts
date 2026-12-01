// Artists index (portrait grid): filtering, sorting, letter sections and the
// row layout the windowed grid renders from. Pure, so it is tested directly.
import { Artist, SourceId } from '../../types';

export type IndexFilter = 'all' | SourceId;
export type IndexSort = 'az' | 'albums';

export const INDEX_LETTERS = ['A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','V','W','X','Y','Z','#'];

/** Section letter for a name: its first character (accents folded) if A-Z, else '#'. */
export function indexLetter(name: string): string {
  const first = name.trim().normalize('NFD').charAt(0).toUpperCase();
  return /[A-Z]/.test(first) ? first : '#';
}

/** Up to two initials for the no-photo tile ("Daft Punk" -> "DP", "The Cure" -> "C"). */
export function artistInitials(name: string): string {
  const words = name.replace(/^the\s+/i, '').split(/\s+/);
  const letters = words
    .map(w => /[\p{L}\p{N}]/u.exec(w)?.[0])
    .filter((c): c is string => !!c)
    .slice(0, 2);
  return letters.length ? letters.join('').toUpperCase() : '·';
}

/** Whether the artist is present in `source` (its own source or a merged alternate). */
export function hasSource(a: Pick<Artist, 'source' | 'alternates'>, source: SourceId): boolean {
  return a.source === source || !!a.alternates?.some(alt => alt.source === source);
}

export function filterArtists<T extends Artist>(artists: T[], filter: IndexFilter): T[] {
  return filter === 'all' ? artists : artists.filter(a => hasSource(a, filter));
}

const byName = (a: Artist, b: Artist) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true });

const byLetterThenName = (a: Artist, b: Artist) => {
  const la = indexLetter(a.name), lb = indexLetter(b.name);
  if (la !== lb) return la === '#' ? 1 : lb === '#' ? -1 : la.localeCompare(lb);
  return byName(a, b);
};

/** A-Z groups digits/symbols under '#' at the end; Most albums breaks ties by name. */
export function sortArtists<T extends Artist>(artists: T[], sort: IndexSort): T[] {
  const out = artists.slice();
  if (sort === 'albums') out.sort((a, b) => (b.albumCount || 0) - (a.albumCount || 0) || byName(a, b));
  else out.sort(byLetterThenName);
  return out;
}

export type IndexRow<T> =
  | { kind: 'header'; letter: string; count: number }
  | { kind: 'tiles'; letter: string | null; items: T[] };

/**
 * Rows for the grid: A-Z gets a header row per letter followed by its tile
 * rows; other sorts are one unsectioned run of tile rows. `artists` must
 * already be sorted.
 */
export function buildRows<T extends Artist>(artists: T[], sort: IndexSort, columns: number): IndexRow<T>[] {
  const cols = Math.max(1, Math.floor(columns));
  const rows: IndexRow<T>[] = [];
  const chunk = (items: T[], letter: string | null) => {
    for (let i = 0; i < items.length; i += cols) rows.push({ kind: 'tiles', letter, items: items.slice(i, i + cols) });
  };
  if (sort !== 'az') { chunk(artists, null); return rows; }
  let i = 0;
  while (i < artists.length) {
    const letter = indexLetter(artists[i].name);
    let j = i;
    while (j < artists.length && indexLetter(artists[j].name) === letter) j++;
    rows.push({ kind: 'header', letter, count: j - i });
    chunk(artists.slice(i, j), letter);
    i = j;
  }
  return rows;
}

export interface RowLayout { tops: number[]; heights: number[]; total: number }

/**
 * Row tops/heights. `sectionGap` is extra space before every header but the
 * first (Collection's year groups: mb-8 below a grid whose last row already
 * carries one grid gap).
 */
export function layoutRows(rows: IndexRow<unknown>[], tileRowHeight: number, headerHeight: number, sectionGap = 0): RowLayout {
  const tops: number[] = [], heights: number[] = [];
  let y = 0;
  rows.forEach((r, i) => {
    if (r.kind === 'header' && i > 0) y += sectionGap;
    const h = r.kind === 'header' ? headerHeight : tileRowHeight;
    tops.push(y); heights.push(h); y += h;
  });
  return { tops, heights, total: y };
}

export interface Section { letter: string; header: number; end: number; top: number; bottom: number }

/** Letter sections: header row index, end row (exclusive) and pixel span (header top to last row bottom). */
export function sectionsOf<T>(rows: IndexRow<T>[], layout: RowLayout): Section[] {
  const out: Section[] = [];
  rows.forEach((r, i) => {
    if (r.kind !== 'header') return;
    const prev = out[out.length - 1];
    if (prev) { prev.end = i; prev.bottom = layout.tops[i - 1] + layout.heights[i - 1]; }
    out.push({ letter: r.letter, header: i, end: rows.length, top: layout.tops[i], bottom: layout.total });
  });
  return out;
}

/** Index of the last row whose top is at or above `y` (0 if none). */
function rowAt(tops: number[], y: number): number {
  let lo = 0, hi = tops.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (tops[mid] <= y) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** Rows [start, end) that intersect the viewport (offset = how far the list top is scrolled past), plus `buffer` px each side. */
export function visibleRange(layout: RowLayout, offset: number, viewport: number, buffer: number): { start: number; end: number } {
  const n = layout.tops.length;
  if (n === 0) return { start: 0, end: 0 };
  const start = rowAt(layout.tops, Math.max(0, offset - buffer));
  const end = rowAt(layout.tops, Math.max(0, offset + viewport + buffer)) + 1;
  return { start, end: Math.min(n, end) };
}

/** Letter of the section under `y` (list coordinates), or null for unsectioned sorts. */
export function letterAt<T>(rows: IndexRow<T>[], layout: RowLayout, y: number): string | null {
  if (rows.length === 0) return null;
  const r = rows[rowAt(layout.tops, Math.max(0, y))];
  return r.letter;
}

/** Row index of a letter's header, or -1. */
export function headerRowOf<T>(rows: IndexRow<T>[], letter: string): number {
  return rows.findIndex(r => r.kind === 'header' && r.letter === letter);
}

/** Column count for a container width so tiles stay at least `minTile` px wide. */
export function columnsFor(width: number, minTile: number, gap: number): number {
  if (width <= 0) return 1;
  return Math.max(2, Math.floor((width + gap) / (minTile + gap)));
}

/** "3 ALBUMS", "1 ALBUM"; empty for 0 (Spotify's followed-artists list has no album count). */
export function albumCountLabel(n: number): string {
  if (!n || n <= 0) return '';
  return `${n} ${n === 1 ? 'ALBUM' : 'ALBUMS'}`;
}
