// Home page layout (the Discover shelves): order, hidden shelves, per-shelf size,
// density, header options, featured banner and pinned items.
// Per-machine preference, stored in localStorage. Older saved JSON (order,
// hidden, hero) still loads; every newer field falls back to its default.

import type { ShelfId } from './discover';
import type { SourceId } from '../types';

export type TileSize = 'small' | 'large';
export type Density = 'compact' | 'comfortable';
/** What the featured banner shows: new from your artists, the first pinned album, a daily random server album, or nothing. */
export type HeroSource = 'new' | 'pinned' | 'random' | 'off';
export type PinKind = 'album' | 'playlist' | 'artist';

export interface ShelfStyle {
  rows: 1 | 2;
  size: TileSize;
}

/** Enough to render a pinned tile without a refetch. */
export interface PinnedItem {
  kind: PinKind;
  id: string;
  title: string;
  /** Artist name for albums, track count for playlists, genre for artists. */
  subtitle?: string;
  artistId?: string;
  cover?: string;
  source?: SourceId;
}

export interface HomeLayout {
  /** Shelf order as the user arranged it. Shelves not listed keep their default position at the end. */
  order: ShelfId[];
  /** Default-on shelves the user switched off. */
  hidden: ShelfId[];
  /** Opt-in shelves (OPT_IN_SHELVES) the user switched on. */
  shown: ShelfId[];
  /** Per-shelf overrides of rows and tile size. */
  shelf: Partial<Record<ShelfId, Partial<ShelfStyle>>>;
  density: Density;
  /** Time-of-day greeting as the title; off shows "Home". */
  greeting: boolean;
  /** The "Navidrome + Spotify" line under the title. */
  sourcesLine: boolean;
  heroSource: HeroSource;
  /** Decade for the decade shelf (e.g. 1990), or null to rotate daily. */
  decade: number | null;
  pins: PinnedItem[];
}

/** Shelves that start switched off. */
export const OPT_IN_SHELVES: ShelfId[] = ['recentlyLiked', 'spotlight', 'decadePick'];

const KEY = 'gutemusik.homeLayout';
export const DEFAULT_HOME_LAYOUT: HomeLayout = {
  order: [], hidden: [], shown: [], shelf: {}, density: 'comfortable',
  greeting: true, sourcesLine: true, heroSource: 'new', decade: null, pins: [],
};

const HERO_SOURCES: HeroSource[] = ['new', 'pinned', 'random', 'off'];
const PIN_KINDS: PinKind[] = ['album', 'playlist', 'artist'];

const strings = (v: unknown): ShelfId[] => (Array.isArray(v) ? v.filter((x): x is ShelfId => typeof x === 'string') : []);
const optStr = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

function parseStyles(v: unknown): HomeLayout['shelf'] {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: HomeLayout['shelf'] = {};
  for (const [id, raw] of Object.entries(v as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const st: Partial<ShelfStyle> = {};
    if (r.rows === 1 || r.rows === 2) st.rows = r.rows;
    if (r.size === 'small' || r.size === 'large') st.size = r.size;
    out[id as ShelfId] = st;
  }
  return out;
}

function parsePins(v: unknown): PinnedItem[] {
  if (!Array.isArray(v)) return [];
  const out: PinnedItem[] = [];
  for (const raw of v) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    if (!PIN_KINDS.includes(r.kind as PinKind) || typeof r.id !== 'string' || !r.id) continue;
    if (out.some(p => p.kind === r.kind && p.id === r.id)) continue;
    out.push({
      kind: r.kind as PinKind,
      id: r.id,
      title: typeof r.title === 'string' ? r.title : '',
      subtitle: optStr(r.subtitle),
      artistId: optStr(r.artistId),
      cover: optStr(r.cover),
      source: r.source === 'spotify' || r.source === 'navidrome' ? r.source : undefined,
    });
  }
  return out;
}

/** Any saved JSON (including the old { order, hidden, hero } shape) → a complete layout. */
export function parseHomeLayout(p: unknown): HomeLayout {
  const o = (p && typeof p === 'object' && !Array.isArray(p) ? p : {}) as Record<string, unknown>;
  const heroSource: HeroSource = HERO_SOURCES.includes(o.heroSource as HeroSource)
    ? (o.heroSource as HeroSource)
    : o.hero === false ? 'off' : 'new';
  return {
    order: strings(o.order),
    hidden: strings(o.hidden),
    shown: strings(o.shown),
    shelf: parseStyles(o.shelf),
    density: o.density === 'compact' ? 'compact' : 'comfortable',
    greeting: typeof o.greeting === 'boolean' ? o.greeting : true,
    sourcesLine: typeof o.sourcesLine === 'boolean' ? o.sourcesLine : true,
    heroSource,
    decade: typeof o.decade === 'number' && Number.isInteger(o.decade) && o.decade % 10 === 0 ? o.decade : null,
    pins: parsePins(o.pins),
  };
}

let cached: HomeLayout | null = null;
const subs = new Set<(l: HomeLayout) => void>();

export function getHomeLayout(): HomeLayout {
  if (cached) return cached;
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null;
    cached = parseHomeLayout(raw ? JSON.parse(raw) : {});
  } catch {
    cached = { ...DEFAULT_HOME_LAYOUT };
  }
  return cached;
}

export function setHomeLayout(next: HomeLayout): void {
  cached = next;
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* ignore */ }
  subs.forEach(s => s(next));
}

/** Test hook: forget the in-memory copy so the next get re-reads storage. */
export function resetHomeLayoutCache(): void {
  cached = null;
}

export function onHomeLayout(cb: (l: HomeLayout) => void): () => void {
  subs.add(cb);
  return () => { subs.delete(cb); };
}

// ─── Shelves ────────────────────────────────────────────────────────

export function isShelfHidden(layout: HomeLayout, id: ShelfId): boolean {
  return OPT_IN_SHELVES.includes(id) ? !layout.shown.includes(id) : layout.hidden.includes(id);
}

/** All available shelves in the user's order (hidden ones included). */
export function orderedShelves(available: ShelfId[], layout: HomeLayout): ShelfId[] {
  const known = layout.order.filter(id => available.includes(id));
  return [...known, ...available.filter(id => !known.includes(id))];
}

/** The shelves to render, in order. */
export function visibleShelves(available: ShelfId[], layout: HomeLayout): ShelfId[] {
  return orderedShelves(available, layout).filter(id => !isShelfHidden(layout, id));
}

/** Move `id` one step up (-1) or down (+1) among the available shelves. */
export function moveShelf(available: ShelfId[], layout: HomeLayout, id: ShelfId, dir: -1 | 1): HomeLayout {
  const list = orderedShelves(available, layout);
  const i = list.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return layout;
  [list[i], list[j]] = [list[j], list[i]];
  // Keep ordering info for shelves of a source that is offline right now.
  const rest = layout.order.filter(x => !list.includes(x));
  return { ...layout, order: [...list, ...rest] };
}

export function toggleShelf(layout: HomeLayout, id: ShelfId): HomeLayout {
  const flip = (xs: ShelfId[]) => (xs.includes(id) ? xs.filter(x => x !== id) : [...xs, id]);
  return OPT_IN_SHELVES.includes(id) ? { ...layout, shown: flip(layout.shown) } : { ...layout, hidden: flip(layout.hidden) };
}

/** Rows and tile size for a shelf. Track lists default to two rows (12 tracks), tile rows to one. */
export function shelfStyle(layout: HomeLayout, id: ShelfId, kind: 'album' | 'artist' | 'track' = 'album'): ShelfStyle {
  const o = layout.shelf[id] ?? {};
  return { rows: o.rows ?? (kind === 'track' ? 2 : 1), size: o.size ?? 'large' };
}

export function setShelfStyle(layout: HomeLayout, id: ShelfId, patch: Partial<ShelfStyle>): HomeLayout {
  return { ...layout, shelf: { ...layout.shelf, [id]: { ...(layout.shelf[id] ?? {}), ...patch } } };
}

// ─── Pins ───────────────────────────────────────────────────────────

export const PIN_ACTION = 'Pin to Home';
export const UNPIN_ACTION = 'Unpin from Home';

/** Context-menu type ('Album', 'Artist', 'Playlist') → pin kind, or null when it can't be pinned. */
export function pinKindOf(menuType: string): PinKind | null {
  const t = menuType.toLowerCase();
  return PIN_KINDS.includes(t as PinKind) ? (t as PinKind) : null;
}

/** The minimal record kept for an album / artist / playlist. */
export function pinFromItem(item: any, kind: PinKind): PinnedItem | null {
  if (!item || typeof item.id !== 'string' || !item.id) return null;
  const source: SourceId | undefined = item.source === 'spotify' || item.source === 'navidrome' ? item.source : undefined;
  if (kind === 'artist') {
    return { kind, id: item.id, title: item.name ?? item.title ?? '', subtitle: optStr(item.genre), cover: optStr(item.cover), source };
  }
  if (kind === 'album') {
    return { kind, id: item.id, title: item.title ?? '', subtitle: optStr(item.artist), artistId: optStr(item.artistId), cover: optStr(item.cover), source };
  }
  return { kind, id: item.id, title: item.title ?? '', subtitle: item.count ? `${item.count} tracks` : undefined, cover: optStr(item.cover), source };
}

export function isPinned(layout: HomeLayout, kind: PinKind, id: string): boolean {
  return layout.pins.some(p => p.kind === kind && p.id === id);
}

/** Appends (newest pin last, in pin order); pinning twice is a no-op. */
export function pinItem(layout: HomeLayout, pin: PinnedItem): HomeLayout {
  if (isPinned(layout, pin.kind, pin.id)) return layout;
  return { ...layout, pins: [...layout.pins, pin] };
}

export function unpinItem(layout: HomeLayout, kind: PinKind, id: string): HomeLayout {
  return { ...layout, pins: layout.pins.filter(p => !(p.kind === kind && p.id === id)) };
}

export function movePin(layout: HomeLayout, index: number, dir: -1 | 1): HomeLayout {
  const j = index + dir;
  if (index < 0 || j < 0 || index >= layout.pins.length || j >= layout.pins.length) return layout;
  const pins = [...layout.pins];
  [pins[index], pins[j]] = [pins[j], pins[index]];
  return { ...layout, pins };
}
