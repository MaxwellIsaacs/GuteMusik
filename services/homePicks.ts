// Locally derived Home shelves: daily-seeded picks over the merged library.
// No requests: spotlight, decade pick and the random banner use the library
// snapshot LibraryContext already holds. Pure, so the seeds are testable.

import { Album, Artist } from '../types';
import { normalizeText } from './library/normalize';
import type { PinnedItem } from './homeLayout';

/** policy: a decade needs this many albums to be rotated in (a thinner one is still choosable). */
export const DECADE_MIN_ALBUMS = 4;
/** policy: albums an artist needs in the library to be preferred for the spotlight. */
export const SPOTLIGHT_MIN_ALBUMS = 2;

/** Local calendar day "YYYY-MM-DD": the seed changes at local midnight. */
export function dayKey(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** FNV-1a 32-bit. Stable across runs and platforms. */
export function hashSeed(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** An index in [0, n) for this seed; -1 when n is 0. */
export function seededIndex(seed: string, n: number): number {
  return n > 0 ? hashSeed(seed) % n : -1;
}

/** mulberry32 stream from a string seed. */
function rng(seed: string): () => number {
  let a = hashSeed(seed);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates with a seeded stream; the input is not modified. */
export function seededShuffle<T>(xs: T[], seed: string): T[] {
  const out = [...xs];
  const r = rng(seed);
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ─── Spotlight ──────────────────────────────────────────────────────

/** Library albums credited to `artist`: by id (or an alternate's id), else by normalized artist name. */
export function albumsOfArtist(artist: Artist, albums: Album[]): Album[] {
  const ids = new Set([artist.id, ...(artist.alternates ?? []).map(r => r.id)]);
  const name = normalizeText(artist.name);
  return albums.filter(a => (a.artistId && ids.has(a.artistId)) || (!!name && normalizeText(a.artist) === name));
}

/**
 * Today's artist: a seeded pick among library artists with at least
 * SPOTLIGHT_MIN_ALBUMS albums in the library (any with one, if none has more).
 * Their albums come newest first.
 */
export function pickSpotlight(artists: Artist[], albums: Album[], day: string): { artist: Artist; albums: Album[] } | null {
  const withAlbums = [...artists]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) // seed is over a stable order, not library order
    .map(artist => ({ artist, albums: albumsOfArtist(artist, albums) }))
    .filter(x => x.albums.length > 0);
  const rich = withAlbums.filter(x => x.albums.length >= SPOTLIGHT_MIN_ALBUMS);
  const pool = rich.length ? rich : withAlbums;
  const i = seededIndex(`spotlight|${day}`, pool.length);
  if (i < 0) return null;
  const pick = pool[i];
  return { artist: pick.artist, albums: [...pick.albums].sort((a, b) => (b.year ?? '').localeCompare(a.year ?? '')) };
}

// ─── Decade pick ────────────────────────────────────────────────────

/** "1994" → 1990; missing or odd years → null. */
export function decadeOf(year: string | undefined): number | null {
  const m = year ? /^(\d{4})/.exec(year) : null;
  if (!m) return null;
  const y = Number(m[1]);
  return y >= 1900 && y <= 2100 ? Math.floor(y / 10) * 10 : null;
}

/** Albums by decade, decades ascending. Albums without a year are left out. */
export function groupByDecade(albums: Album[]): Map<number, Album[]> {
  const m = new Map<number, Album[]>();
  for (const a of albums) {
    const d = decadeOf(a.year);
    if (d === null) continue;
    const list = m.get(d);
    if (list) list.push(a); else m.set(d, [a]);
  }
  return new Map([...m.entries()].sort((x, y) => x[0] - y[0]));
}

/**
 * The decade to show: the chosen one when it has albums, else a daily rotation
 * over decades with at least DECADE_MIN_ALBUMS (any non-empty decade if none
 * has that many). Albums are shuffled with the day seed, capped.
 */
export function pickDecade(albums: Album[], day: string, chosen: number | null, limit: number): { decade: number; albums: Album[] } | null {
  const groups = groupByDecade(albums);
  let decade: number | undefined;
  if (chosen !== null && groups.has(chosen)) decade = chosen;
  else {
    const all = [...groups.keys()];
    const full = all.filter(d => groups.get(d)!.length >= DECADE_MIN_ALBUMS);
    const pool = full.length ? full : all;
    const i = seededIndex(`decade|${day}`, pool.length);
    if (i >= 0) decade = pool[i];
  }
  if (decade === undefined) return null;
  return { decade, albums: seededShuffle(groups.get(decade)!, `decade-albums|${day}|${decade}`).slice(0, limit) };
}

// ─── Banner ─────────────────────────────────────────────────────────

/** Today's random album from the server (Navidrome-primary albums), or from the whole library if there are none. */
export function dailyServerAlbum(albums: Album[], day: string): Album | undefined {
  const server = albums.filter(a => a.source !== 'spotify');
  const pool = (server.length ? server : albums).slice().sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const i = seededIndex(`hero|${day}`, pool.length);
  return i >= 0 ? pool[i] : undefined;
}

/** A pinned album as an Album, for tiles and the banner. */
export function pinAsAlbum(p: PinnedItem): Album {
  return {
    id: p.id, title: p.title, artist: p.subtitle ?? '', artistId: p.artistId,
    trackCount: 0, size: 'medium', cover: p.cover ?? '', source: p.source,
  };
}
